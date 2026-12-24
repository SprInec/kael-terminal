"""Run with python3 tests/tmux-interaction.py /path/to/built/tmux."""
from pathlib import Path
import os
import runpy
import subprocess
import sys
import tempfile
import time

binary = str(Path(sys.argv[1]).resolve())
config = Path(__file__).resolve().parents[1] / 'config/tmux'


palette_module = runpy.run_path(str(config / 'palette.py'))
action_count = len(palette_module['BINDINGS']) + len(palette_module['TOOLS'])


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


def check_pane_keys():
    def active():
        return run('inner', 'display', '-p', '#{pane_id}')

    original = active()
    for key, opposite, edge in [('w', 's', 'top'), ('s', 'w', 'bottom'),
                                ('a', 'd', 'left'), ('d', 'a', 'right')]:
        keys('C-' + key)
        wait_for(lambda rows: active() != original)
        new = active()
        assert run('inner', 'display', '-p', '#{pane_at_' + edge + '}') == '1'
        assert run('inner', 'display', '-p', '#{pane_current_path}') == str(config)
        keys('M-' + opposite)
        wait_for(lambda rows: active() == original)
        keys('M-' + key)
        wait_for(lambda rows: active() == new)
        keys('M-' + key, 'C-q')
        wait_for(lambda rows: run('inner', 'list-panes', '-F', '#{pane_id}') == original)


def check_progress():
    # Keep a single foreground process alive. A title acknowledges each write
    # without adding a newline that would clear inferred inline progress.
    writer = r"""
import os, tty
tty.setraw(0)
i = 0
while True:
    os.write(1, b'\033]2;ready%d\007' % i)
    os.write(1, bytes.fromhex(input()))
    i += 1
"""
    run('meters', 'new', '-d', sys.executable, '-c', writer)
    run('meters', 'set', '-w', 'pane-border-type', 'separate')
    run('meters', 'set', '-w', '@pane-border-progress', 'on')

    def expect(i, expected, sample):
        until = time.monotonic() + 3
        while time.monotonic() < until:
            state = run('meters', 'display', '-p',
                        '#{pane_title} #{pane_pb_state} #{pane_pb_progress}')
            if state.startswith(f'ready{i} '):
                assert state == f'ready{i} {expected}', (sample, state, expected)
                return
            time.sleep(.02)
        raise AssertionError((sample, state))

    expect(0, 'hidden 0', 'startup')
    for i, (sample, percent) in enumerate([
        ('\rCPU 65%', None),
        ('\033[2Kgpu0: 82% (41/50)', None),
        ('\r\033[32mGPU-Util\033[0m [#####] 52%', None),
        ('\rMem: 3/8 37.5%', None),
        ('\r显存 6/12 (50%)', None),
        ('\r[75%] 磁盘使用率', None),
        ('\r65 %', None),
        ('\rmenu 3/10', None),
        ('\r3/10', None),
        ('\r2026/12/22', None),
        ('\rPage 3/10', None),
        ('\r\033]777;kael-nav;zsh;1/4\007\r[80%] preview', None),
        ('\033]777;kael-nav;clear\007', None),
        ('\n\rfile 42% 1.5MB/s 00:05 ETA', 42),
        ('\rgpu.bin 56% 1.5MB/s', 56),
        ('\rEpoch 63%|██  | 63/100 [00:02, 30it/s]', 63),
        ('\n[35%] Building program', 35),
        ('\nReceiving objects: 45% (9/20)', 45),
        ('\n.......... 55%', 55),
        ('\nprogress: 2/8', 25),
        ('\n% Total % Received % Xferd\n 67 1000 40 400 20 200', 67),
        ('\033]9;4;1;38\007\rCPU 72%', 38),
        ('\033]777;kael-nav;menu;2/5\007', 38),
        ('\033]777;kael-nav;clear\007', 38),
        ('\033]9;4;0;0\007', None),
    ], 1):
        run('meters', 'send-keys', sample.encode().hex(), 'C-j')
        expect(i, 'hidden 0' if percent is None else f'normal {percent}', sample)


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
        check_progress()
        run('inner', 'new', '-d', '-c', str(config), 'bash --norc')
        run('inner', 'source', str(root / 'inner.conf'))
        run('outer', 'new', '-d', '-x', '110', '-y', '24', 'env', '-u', 'TMUX',
            binary, '-S', str(root / 'inner'), 'attach')
        run('inner', 'rename-window', 'previous')
        run('inner', 'send-keys', 'echo preview-marker', 'Enter')
        run('inner', 'select-pane', '-T', 'original-title')
        wait_for(lambda rows: 'original-title' in rows[0])
        check_pane_keys()
        target = run('inner', 'split-window', '-dhP', '-F', '#{pane_id}', 'bash --norc')
        wait_for(lambda rows: sum('bash' in row for row in rows[1:]) >= 1)
        keys('-l', "\033[<24;90;5M\033[<24;90;5m\033[200~'/tmp/drop test' \033[201~")
        wait_for(lambda rows: 'drop test' in run('inner', 'capture-pane', '-pt', target))
        assert run('inner', 'display', '-p', '#{pane_id}') == target
        run('inner', 'kill-pane', '-t', target)
        keys('C-b', 'Space')
        wait_for(lambda rows: 'Kael Command Palette' in ''.join(rows))
        keys('keymap')
        wait_for(lambda rows: '快捷键设置' in ''.join(rows))
        keys('Enter')
        wait_for(lambda rows: '当前按键' in ''.join(rows))
        keys('Down', 'Enter', 'C-s')
        wait_for(lambda rows: '已用于' in ''.join(rows))
        keys('Enter', 'F3', 's')
        wait_for(lambda rows: '已保存并同步到 Kael 和当前 tmux' in ''.join(rows))
        assert 'split-window' in run('inner', 'list-keys', '-T', 'root', 'F3')
        keys('r', 's', 'q')
        wait_for(lambda rows: '当前按键' not in ''.join(rows))
        assert 'split-window' in run('inner', 'list-keys', '-T', 'root', 'C-w')
        # A half-filled transfer keeps the normal idle colour on the remaining border.
        run('inner', 'send-keys', r"printf '\033]9;4;1;50\007'", 'Enter')
        def transfer_visible(rows):
            frame = run('outer', 'capture-pane', '-p', '-e')
            return '38;2;122;175;255' in frame and '38;2;46;52;50' in frame

        wait_for(transfer_visible)
        run('inner', 'send-keys', r"printf '\033]9;4;0;0\007'", 'Enter')
        # Inspect the actual outer frame, not the menu's own accent text.
        def border(colour):
            line = run('outer', 'capture-pane', '-p', '-e').splitlines()[0]
            return '38;2;' + colour in (line.split("┌")[0] if colour == tip else line)

        mint, teal, tip = '133;230;189', '66;217;200', '200;255;237'
        def no_transfer():
            assert run('inner', 'display', '-p', '#{pane_pb_state}') == 'hidden'

        run('inner', 'send-keys', 'zsh -fi', 'Enter')
        run('inner', 'send-keys', "autoload -Uz compinit; compinit -D; "
            f"source {config.parent}/zsh/completion.zsh; PROMPT='nav-ready> '", 'Enter')
        wait_for(lambda rows: any('nav-ready> ' in r and 'PROMPT' not in r for r in rows))
        for i in range(4):
            (root / f'example{i}').mkdir()
        keys('cd ~/example', 'Tab', 'Tab')
        wait_for(lambda rows: '1/4' in ''.join(rows) and border(mint))
        run('inner', 'set', '-p', '@pane-task', 'build:test:50')
        wait_for(lambda rows: border('124;203;255') and not border(mint))
        keys('Down')
        wait_for(lambda rows: '2/4' in ''.join(rows) and border('124;203;255'))
        run('inner', 'set', '-pu', '@pane-task')
        wait_for(lambda rows: '2/4' in ''.join(rows) and border(mint))
        no_transfer()
        keys('End')
        wait_for(lambda rows: '4/4' in ''.join(rows) and border(tip))
        keys('Tab')
        wait_for(lambda rows: '1/4' in ''.join(rows))
        wait_for(lambda rows: not border(tip))
        keys('xyz')
        wait_for(lambda rows: '没有匹配项' in ''.join(rows) and not border(mint))
        keys('C-u')
        wait_for(lambda rows: border(mint))
        keys('Escape')
        wait_for(lambda rows: not border(mint))
        for cancel in ('Enter', 'C-c'):
            keys('C-u', 'cd ~/example', 'Tab', 'Tab')
            wait_for(lambda rows: border(mint))
            keys(cancel)
            wait_for(lambda rows: not border(mint))
        keys('C-u', 'exit', 'Enter')
        wait_for(lambda rows: run('inner', 'display', '-p', '#{pane_current_command}') == 'bash')
        run('inner', 'send-keys', str(config.parents[1] / 'bin/kael'), 'Enter')
        wait_for(lambda rows: '搜索命令' in ''.join(rows))
        keys('End')
        wait_for(lambda rows: border(teal) and border(tip))
        no_transfer()
        keys('q')
        wait_for(lambda rows: not border(teal))
        keys(r"""python3 -uc 'import time; print("\rPage 3/10", end=""); time.sleep(1)'""", 'Enter')
        wait_for(lambda rows: border(teal))
        no_transfer()
        wait_for(lambda rows: not border(teal))
        keys('clear; echo preview-marker', 'Enter')
        wait_for(lambda rows: 'preview-marker' in rows[1])
        keys('C-b', 'Space')
        wait_for(lambda rows: 'Kael Command Palette' in ''.join(rows))
        palette = run('outer', 'capture-pane', '-p', '-e')
        assert '48;2;23;27;22' not in palette
        assert '48;2;52;70;42' in palette
        keys('M-2')
        wait_for(lambda rows: f'2/{action_count}' in ''.join(rows) and 'GPU 训练监控' in ''.join(rows))
        wait_for(lambda rows: border(teal))
        keys('Tab')
        wait_for(lambda rows: '可切换显卡' in ''.join(rows))
        wait_for(lambda rows: border(tip))
        keys('C-u')
        wait_for(lambda rows: f'{action_count}/{action_count}' in ''.join(rows))
        keys('zzzzzzzzz')
        wait_for(lambda rows: f'0/{action_count}' in ''.join(rows) and not border(teal))
        keys('C-u')
        keys('gitoui')
        wait_for(lambda rows: 'Gitoui' in ''.join(rows) and '新建窗口' not in ''.join(rows))
        keys('Escape')
        wait_for(lambda rows: 'Kael Command Palette' not in ''.join(rows))
        assert 'original-title' in screen()[0]
        keys('C-b', 'Space')
        wait_for(lambda rows: 'Kael Command Palette' in ''.join(rows))
        keys('CPU')
        wait_for(lambda rows: 'CPU 核心状态' in ''.join(rows) and f'1/{action_count}' in ''.join(rows))
        keys('Enter')
        wait_for(lambda rows: '逻辑核' in ''.join(rows))
        keys('q')
        wait_for(lambda rows: 'preview-marker' in ''.join(rows) and len(run('inner', 'list-panes').splitlines()) == 1)
        keys('C-b')
        wait_for(lambda rows: '命令面板' in ''.join(rows))
        keys('Space')
        wait_for(lambda rows: 'Kael Command Palette' in ''.join(rows))
        keys('new terminal')
        wait_for(lambda rows: f'1/{action_count}' in ''.join(rows))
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
            if heading == '目录概览':
                # Change width without changing row count or moving the pointer.
                for count in (36, 12):
                    value = '宽' * count
                    run('inner', 'set', '@kael-path-preview',
                        f'{int(time.time())}|#[bold]{value}|大小')
                    wait_for(lambda rows: any('│ ' + value + ' │' in row for row in rows))
                run('inner', 'set', '-u', '@kael-path-preview')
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
        for socket in ('inner', 'outer', 'observer', 'meters'):
            subprocess.run([binary, '-S', str(root / socket), 'kill-server'], env=env,
                           stderr=subprocess.DEVNULL)
