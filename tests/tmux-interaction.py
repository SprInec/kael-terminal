"""Run with python3 tests/tmux-interaction.py /path/to/built/tmux."""
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import time

binary = str(Path(sys.argv[1]).resolve())
config = Path(__file__).resolve().parents[1] / 'config/tmux'


def run(socket, *args):
    return subprocess.check_output([binary, '-S', str(root / socket), '-f', '/dev/null', *args],
                                   text=True, env=env).rstrip()


def screen():
    return run('outer', 'capture-pane', '-p').splitlines()


def keys(*args):
    run('outer', 'send-keys', *args)


def wait_for(predicate):
    until = time.monotonic() + 3
    while time.monotonic() < until:
        rows = screen()
        if rows and predicate(rows):
            return
        time.sleep(.04)
    raise AssertionError([r.strip(' │') for r in rows if r.strip(' │')][-8:])


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    env = dict(os.environ, HOME=tmp, XDG_CONFIG_HOME=tmp, KAEL_TMUX_BIN=binary, LC_ALL='C.UTF-8', SHELL='/bin/bash')
    env.pop('TMUX', None)
    env.pop('NO_COLOR', None)  # Exercise the dashboard heat palette.
    env['PATH'] = tmp + os.pathsep + env['PATH']
    (root / 'btop').write_text('#!/bin/sh\npwd > "$HOME/launch-dir"\n')
    (root / 'btop').chmod(0o755)
    (root / 'tmux').symlink_to(config)
    base = (config / 'tmux.conf').read_text().replace('@@TMUX_STATUS@@', str(config / 'status.conf'))
    (root / 'base').write_text(base.replace('@@ZSH@@', '/bin/bash').replace('@@TMUX_SESSIONX@@', 'true'))
    (root / 'inner.conf').write_text((config / 'independent-borders.conf').read_text()
                                     .replace('@@TMUX_BASE@@', str(root / 'base')))
    try:
        run('inner', 'new', '-d', '-c', str(config), 'bash --norc')
        run('inner', 'source', str(root / 'inner.conf'))
        run('outer', 'new', '-d', '-x', '110', '-y', '24', 'env', '-u', 'TMUX',
            binary, '-S', str(root / 'inner'), 'attach')
        run('inner', 'rename-window', 'previous')
        run('inner', 'send-keys', 'echo preview-marker', 'Enter')
        run('inner', 'select-pane', '-T', 'original-title')
        wait_for(lambda rows: 'original-title' in rows[0])
        # A half-filled transfer keeps the normal idle colour on the remaining border.
        run('inner', 'send-keys', r"printf '\033]9;4;1;50\007'", 'Enter')
        def transfer_visible(rows):
            frame = run('outer', 'capture-pane', '-p', '-e')
            return '38;2;122;175;255' in frame and '38;2;46;52;50' in frame

        wait_for(transfer_visible)
        run('inner', 'send-keys', r"printf '\033]9;4;0;0\007'", 'Enter')
        keys('C-b', 'Space')
        wait_for(lambda rows: 'Kael Command Palette' in ''.join(rows))
        palette = run('outer', 'capture-pane', '-p', '-e')
        assert '48;2;23;27;22' not in palette
        assert '48;2;52;70;42' in palette
        keys('M-2')
        wait_for(lambda rows: '2/25' in ''.join(rows) and 'GPU 训练监控' in ''.join(rows))
        keys('Tab')
        wait_for(lambda rows: '可切换显卡' in ''.join(rows))
        keys('C-u')
        wait_for(lambda rows: '25/25' in ''.join(rows))
        keys('zzzzzzzzz')
        wait_for(lambda rows: '0/25' in ''.join(rows))
        keys('C-u')
        keys('gitoui')
        wait_for(lambda rows: 'Gitoui' in ''.join(rows) and '新建窗口' not in ''.join(rows))
        keys('Escape')
        wait_for(lambda rows: 'Kael Command Palette' not in ''.join(rows))
        assert 'original-title' in screen()[0]
        keys('C-b', 'Space')
        wait_for(lambda rows: 'Kael Command Palette' in ''.join(rows))
        keys('CPU')
        wait_for(lambda rows: 'CPU 核心状态' in ''.join(rows) and '1/25' in ''.join(rows))
        keys('Enter')
        wait_for(lambda rows: '逻辑核' in ''.join(rows))
        keys('q')
        wait_for(lambda rows: 'preview-marker' in ''.join(rows) and len(run('inner', 'list-panes').splitlines()) == 1)
        keys('C-b')
        wait_for(lambda rows: '命令面板' in ''.join(rows))
        keys('Space')
        wait_for(lambda rows: 'Kael Command Palette' in ''.join(rows))
        keys('new terminal')
        wait_for(lambda rows: '1/25' in ''.join(rows))
        keys('Enter')
        wait_for(lambda rows: 'Kael Command Palette' not in ''.join(rows))
        time.sleep(.65)
        assert 'Prefix' not in ''.join(screen())
        assert len(run('inner', 'list-windows').splitlines()) == 2, (screen(), run('inner','show-messages')[:400])
        run('outer', 'resize-window', '-x', '205')
        wait_for(lambda rows: 'CPU' in rows[-1] and 'previous' in rows[-1])
        assert 'previous-' not in screen()[-1]
        status = run('outer', 'capture-pane', '-p', '-e').splitlines()[-1]
        assert '48;2;23;27;22' not in status, repr(status)
        assert '48;2;41;51;34' in status, repr(status)

        def mouse(button, column, row=24, final='M'):
            keys('-l', f'\033[<{button};{column};{row}{final}')

        mouse(35, screen()[-1].index('previous') + 2)
        wait_for(lambda rows: 'preview-marker' in ''.join(rows))
        mouse(35, 30, 5)
        wait_for(lambda rows: 'preview-marker' not in ''.join(rows))
        for icon, heading, detail in [('', '目录概览', '大小'), ('', '仓库概览', '上游')]:
            wait_for(lambda rows: icon in rows[-1])
            mouse(35, screen()[-1].index(icon) + 2)
            wait_for(lambda rows: heading in ''.join(rows) and detail in ''.join(rows))
            mouse(35, 30, 5)
            wait_for(lambda rows: heading not in ''.join(rows))
        for label, text in [('CPU', '逻辑核'), ('GPU', '显存')]:
            if label not in screen()[-1]:
                continue
            print('Testing click on', label)
            pos = screen()[-1].index(label) + 7
            mouse(35, pos)
            wait_for(lambda rows: '点击展开' in ''.join(rows))
            line = next(row for row in screen() if '点击展开' in row)
            wait_for(lambda rows: any('点击展开' in row and row != line for row in rows))
            assert len(run('inner', 'list-panes').splitlines()) == 1
            assert '功耗' in ''.join(screen())
            if label == 'CPU':
                assert '逻辑核' in ''.join(screen())
                assert '00 ▰' in ''.join(screen()) or '00 ▱' in ''.join(screen())
            frame = run('outer', 'capture-pane', '-p', '-e')
            legend = next(row for row in frame.splitlines() if '点击展开' in row)
            assert '38;2;121;191;255' in legend and '38;2;255;112;107' in legend, repr(legend)
            title = next(row for row in frame.splitlines() if f'{label}  ·' in row)
            assert '38;2;177;233;105' in title, repr(title)
            for row in frame.splitlines()[frame.splitlines().index(title):frame.splitlines().index(legend)+2]:
                assert '48;2;23;27;22' not in row, repr(row)
            if len(sys.argv) == 3:
                (Path(sys.argv[2]) / f'{label}-hover.ansi').write_text(frame)
            mouse(35, 30, 5)
            wait_for(lambda rows: '点击展开' not in ''.join(rows))
            mouse(35, pos)
            wait_for(lambda rows: '点击展开' in ''.join(rows))
            mouse(0, pos)
            mouse(0, pos, final='m')
            wait_for(lambda rows: text in ''.join(rows) and '点击展开' not in ''.join(rows))
            assert any('▰' in row or '▱' in row for row in screen())
            if len(sys.argv) == 3:
                (Path(sys.argv[2]) / f'{label}-detail.ansi').write_text(run('outer', 'capture-pane', '-p', '-e'))
            if label == 'CPU':
                keys('Tab')
                wait_for(lambda rows: '展开核心' in ''.join(rows))
            keys('q' if label == 'CPU' else 'Escape')
            wait_for(lambda rows: text not in ''.join(rows))
            time.sleep(.35)
        run('outer', 'resize-window', '-x', '110')
        # The guide keeps its own green even when the active pane is red.
        run('inner', 'set', '-p', '@pane-prompt-failed', '1')
        keys('C-b')
        wait_for(lambda rows: 'SessionX' in ''.join(rows))
        frame = run('outer', 'capture-pane', '-p', '-e')
        for row in frame.splitlines()[-11:-2]:
            assert '38;2;177;233;105' in row and '48;2;23;27;22' not in row, repr(row)
        if len(sys.argv) == 3:
            (Path(sys.argv[2]) / 'prefix.ansi').write_text(frame)
        run('inner', 'set', '-pu', '@pane-prompt-failed')
        run('observer', 'new', '-d', '-x', '110', '-y', '24', 'env', '-u', 'TMUX',
            binary, '-S', str(root / 'inner'), 'attach')
        run('inner', 'send-keys', 'for i in {1..40}; do echo "output-$i"; sleep .01; done', 'Enter')
        wait_for(lambda rows: 'output-40' in ''.join(rows))
        assert 'SessionX' in ''.join(screen()), '\n'.join(screen())
        other = run('observer', 'capture-pane', '-p')
        assert 'output-40' in other and 'SessionX' not in other
        run('observer', 'kill-server')
        assert 'PFX' in screen()[-1] and '帮助' not in screen()[-1]
        assert screen()[-11].index('Prefix') > 42
        run('outer', 'resize-window', '-x', '60')
        wait_for(lambda rows: '新建窗口' in ''.join(rows) and 'SessionX' not in ''.join(rows))
        keys('Escape')
        wait_for(lambda rows: 'Prefix' not in ''.join(rows))
        assert 'output-40' in ''.join(screen())
        keys('C-b')
        wait_for(lambda rows: '帮助' in ''.join(rows))
        keys('%')
        wait_for(lambda rows: '帮助' not in ''.join(rows) and rows[0].count('┌') == 2)
        run('outer', 'resize-window', '-x', '40')
        keys('C-b')
        wait_for(lambda rows: '左右分屏' in ''.join(rows))
        assert '新建窗口' not in ''.join(screen())
        keys('Escape')
        wait_for(lambda rows: 'Prefix' not in ''.join(rows))
        cwd = run('inner', 'display', '-p', '#{pane_current_path}')
        keys('C-b', 'Space')
        wait_for(lambda rows: 'Kael Command Palette' in ''.join(rows))
        keys('monitor')
        wait_for(lambda rows: 'btop' in ''.join(rows) and '新建窗口' not in ''.join(rows))
        keys('Enter')
        wait_for(lambda rows: (root / 'launch-dir').exists() and rows[0].count('┌') == 2)
        assert (root / 'launch-dir').read_text().strip() == cwd
        keys('C-b')
        wait_for(lambda rows: '左右分屏' in ''.join(rows))
        run('outer', 'resize-window', '-x', '19')
        wait_for(lambda rows: 'Space' in ''.join(rows) and len(rows[0]) == 19)
        keys('Left')
        wait_for(lambda rows: 'Prefix' not in ''.join(rows))
    finally:
        for socket in ('inner', 'outer', 'observer'):
            subprocess.run([binary, '-S', str(root / socket), 'kill-server'], env=env,
                           stderr=subprocess.DEVNULL)
