"""Run with python3 tests/tmux-interaction.py /path/to/built/tmux."""
from pathlib import Path
import base64
import os
import json
import runpy
import shutil
import sqlite3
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
    if len(sys.argv) == 3:
        (Path(sys.argv[2]) / 'timeout.txt').write_text('\n'.join(rows))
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
    env = dict(os.environ, HOME=tmp, CODEX_HOME=tmp, XDG_STATE_HOME=tmp, XDG_CONFIG_HOME=tmp, KAEL_TMUX_BIN=binary, LC_ALL='C.UTF-8', SHELL='/bin/bash')
    env.pop('TMUX', None)
    env.pop('NO_COLOR', None)  # Exercise the dashboard heat palette.
    env['PATH'] = tmp + os.pathsep + env['PATH']
    claims = {'email': 'demo@example.org', 'https://api.openai.com/auth': {
        'chatgpt_subscription_active_until': '2030-01-02T12:00:00',
        'chatgpt_plan_type': 'plus', 'chatgpt_account_id': 'test-account', 'chatgpt_user_id': 'test-user'}}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')
    (root / 'auth.json').write_text(json.dumps({'tokens': {'id_token': f'header.{payload}.signature'}}))
    # Keep the child alive through Escape so only tmux can dismiss it.
    (root / 'gitoui').write_text('#!/bin/sh\npwd -P > "$HOME/popup-cwd"\necho git-popup-ready\nexec cat\n')
    (root / 'gitoui').chmod(0o755)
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

        run('outer', 'resize-window', '-x', '270')
        wait_for(lambda rows: '' in rows[-1])
        for icon, heading, detail in [('', '内存概览', '交换'), ('', '根文件系统', '可用'),
                                      ('', '平均负载', '15 分'), ('', '用户与系统', '内核'),
                                      ('', '本地月历', '时区'), ('', '本地月历', '时区')]:
            mouse(35, screen()[-1].index(icon) + 2)
            wait_for(lambda rows: heading in ''.join(rows) and detail in ''.join(rows))
            mouse(35, 30, 5)
            wait_for(lambda rows: heading not in ''.join(rows))
        for icon, title in [('', '内存占用分析'), ('', '磁盘占用分析')]:
            pos = screen()[-1].index(icon) + 2
            mouse(0, pos)
            mouse(0, pos, final='m')
            wait_for(lambda rows: title in ''.join(rows))
            if icon == '':
                keys('.')
                wait_for(lambda rows: '占用分布' in ''.join(rows) and '扫描完成' in ''.join(rows))
                assert '修改时间' in ''.join(screen())
                keys('d')
                wait_for(lambda rows: '输入 YES' in ''.join(rows))
                keys('Escape')
                wait_for(lambda rows: '已取消' in ''.join(rows))
                keys('Tab')
                wait_for(lambda rows: sum('━' in row for row in rows) == 1)
                keys('Tab')
                wait_for(lambda rows: '占用分布' not in ''.join(rows) and 'status.py' in ''.join(rows))
                keys('Tab')
                wait_for(lambda rows: '占用分布' in ''.join(rows))
            else:
                wait_for(lambda rows: 'PSS 分摊' in ''.join(rows) and '占用分布' in ''.join(rows))
                rows = screen()
                y = next(i for i, row in enumerate(rows) if '占用分布' in row) + 1
                if '●' not in rows[y]:
                    y += 1
                x = rows[y].index('●') + 2
                keys('Down')
                wait_for(lambda rows: rows[y][x - 2] != '●')
                def tile_line():
                    return run('outer', 'capture-pane', '-p', '-e').splitlines()[y + 1]

                idle = tile_line()
                mouse(35, x, y + 2)
                wait_for(lambda rows: tile_line() != idle and rows[y][x - 2] != '●' and '悬停' in ''.join(rows))
                mouse(35, x, y - 1)
                wait_for(lambda rows: tile_line() == idle and '悬停' not in ''.join(rows))
                mouse(0, x, y + 2)
                mouse(0, x, y + 2, 'm')
                wait_for(lambda rows: '●' in rows[y] and rows[y].index('●') == x - 2)
                keys('Enter')
                wait_for(lambda rows: 'PID ' in ''.join(rows))
                keys('Left')
                wait_for(lambda rows: '按程序汇总' in ''.join(rows))
            keys('q')
            wait_for(lambda rows: title not in ''.join(rows))
        if shutil.which('btop'):
            run('outer', 'resize-window', '-y', '43')
            wait_for(lambda rows: len(rows) == 43 and 'MEM' in rows[-1])
            for icon, title, marker in [('', '内存监控', 'memory'), ('', '磁盘监控', 'IO%')]:
                pos = screen()[-1].index(icon) + 2
                mouse(2, pos, 43)
                mouse(2, pos, 43, 'm')
                wait_for(lambda rows: title in ''.join(rows) and marker in ''.join(rows))
                for event in (65, 0, 64):
                    mouse(event, 180, 12)
                    if event == 0:
                        mouse(0, 180, 12, 'm')
                    time.sleep(.18)
                    frame = ''.join(screen())
                    assert 'No boxes shown' not in frame and marker in frame
                if icon == '':
                    keys('i')
                    wait_for(lambda rows: any('Free:' in row[135:] for row in rows))
                keys('q')
                wait_for(lambda rows: title not in ''.join(rows))
            assert not (root / 'btop/btop.conf').exists()
        run('outer', 'resize-window', '-x', '205', '-y', '24')
        wait_for(lambda rows: 'CPU' in rows[-1] and len(rows[-1]) <= 205)

        def check_popup_drag():
            def geometry():
                return tuple(map(int, run('inner', 'display', '-p',
                    '#{pane_left} #{pane_top} #{pane_width} #{pane_height}').split()))

            # SGR coordinates start at one, tmux pane offsets at zero.
            left, top, width, height = geometry()
            x = left + width // 2
            mouse(0, x, top)
            mouse(32, x + 1, top + 1)
            mouse(32, x + 3, top + 1)
            mouse(0, x + 3, top + 1, 'm')
            left, top = left + 3, top + 1
            wait_for(lambda rows: geometry() == (left, top, width, height))
            x, y = left + width + 1, top + height + 1
            mouse(0, x, y)
            mouse(32, x - 4, y - 2)
            mouse(0, x - 4, y - 2, 'm')
            wait_for(lambda rows: geometry() == (left, top, width - 4, height - 2))
            x, y = x - 4, top + height // 2
            mouse(0, x, y)
            mouse(32, x + 2, y)
            mouse(0, x + 2, y, 'm')
            wait_for(lambda rows: geometry() == (left, top, width - 2, height - 2))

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
        pos = screen()[-1].index('') + 2
        mouse(0, pos)
        mouse(0, pos, final='m')
        wait_for(lambda rows: 'git-popup-ready' in ''.join(rows))
        check_popup_drag()
        keys('Escape')
        wait_for(lambda rows: len(run('inner', 'list-panes').splitlines()) == 1)
        # Open from a different repository than the client/session start
        # directory, then change directories inside the same live pane.
        repo = root / 'popup repo'
        nested = repo / "user's files"
        nested.mkdir(parents=True)
        subprocess.run(['git', 'init', '-q', '-b', 'popup-check', str(repo)], check=True, env=env)
        pane = run('inner', 'split-window', '-hP', '-F', '#{pane_id}', '-c', str(repo), 'bash --norc')
        run('inner', 'send-keys', '-t', pane, f'cd "{nested.name}"', 'Enter')
        wait_for(lambda rows: 'popup-check' in rows[-1] and
                 run('inner', 'display', '-pt', pane, '#{pane_current_path}') == str(nested))
        pos = screen()[-1].index('') + 2
        mouse(0, pos)
        mouse(0, pos, final='m')
        wait_for(lambda rows: 'git-popup-ready' in ''.join(rows))
        actual = (root / 'popup-cwd').read_text().rstrip('\n')
        assert actual == str(nested), (actual, nested)
        keys('Escape')
        wait_for(lambda rows: 'git-popup-ready' not in ''.join(rows))
        run('inner', 'kill-pane', '-t', pane)
        uid = '01234567-1234-1234-1234-0123456789ab'
        db = sqlite3.connect(root / 'state_5.sqlite')
        db.execute('create table threads(id, cwd, title, updated_at, archived, source, rollout_path, model, reasoning_effort)')
        (root / 'sessions').mkdir()
        rollout = root / 'sessions' / 'test.jsonl'
        reset = int(time.time()) + 3600
        meta = {'type': 'session_meta', 'payload': {'creator_account_id': 'test-account',
                                                    'creator_user_id': 'test-user'}}
        limits = {'limit_id': 'codex', 'plan_type': 'plus',
                  'primary': {'window_minutes': 300, 'resets_at': reset, 'used_percent': 27},
                  'secondary': {'window_minutes': 10080, 'resets_at': reset, 'used_percent': 64}}
        rollout.write_text(json.dumps(meta) + '\n' + json.dumps({
            'timestamp': '2026-01-01T00:00:00Z', 'type': 'event_msg', 'payload': {
            'type': 'token_count', 'rate_limits': limits, 'info': {
            'total_token_usage': {'total_tokens': 12345}, 'last_token_usage': {'total_tokens': 100},
            'model_context_window': 400}}}) + '\n')
        db.execute("insert into threads values(?,?,?,1234567890,0,'cli',?,'test-model','high')",
                   (uid, str(config), '检查历史记录与中文标题', str(rollout)))
        db.commit()
        db.close()
        db = sqlite3.connect(root / 'thread_history_1.sqlite')
        db.execute('create table thread_turns(thread_id, turn_id, status, started_at, completed_at, duration_ms, rollout_ordinal)')
        db.execute('create table thread_items(thread_id, item_type, item_json, rollout_ordinal)')
        db.execute("insert into thread_turns values(?, 'turn', 'completed', 1,2,1000,1)", (uid,))
        for i, item in enumerate([{'type': 'userMessage', 'content': [{'text': 'preview-needle'}]},
                                  {'type': 'agentMessage', 'text': '## preview-reply\n- [x] **渲染** `inline`\n```py\n    # sample\n```'}]):
            db.execute('insert into thread_items values(?,?,?,?)', (uid, item['type'], json.dumps(item), i))
        db.commit()
        db.close()
        wait_for(lambda rows: '󸂀 0' in rows[-1])
        pos = screen()[-1].index('󸂀 0') + 2
        mouse(2, pos)
        mouse(2, pos, final='m')
        wait_for(lambda rows: '通知历史' in ''.join(rows) and '通知中心' in ''.join(rows))
        keys('h')
        wait_for(lambda rows: '近 30 天暂无通知' in ''.join(rows))
        db = sqlite3.connect(root / 'thread_history_1.sqlite')
        now = int(time.time())
        db.execute("insert into thread_turns values(?, 'second', 'completed', ?,?,1000,2)", (uid, now - 1, now))
        db.execute("insert into thread_turns values(?, 'third', 'failed', ?,?,1000,3)", (uid, now, now + 1))
        db.commit()
        db.close()
        wait_for(lambda rows: '失败' in ''.join(rows) and '1 / 2' in ''.join(rows))
        keys('R')
        wait_for(lambda rows: '已标为已读' in ''.join(rows))
        keys('u')
        wait_for(lambda rows: '通知已读' in ''.join(rows) and '1 / 2' in ''.join(rows))
        keys('q')
        wait_for(lambda rows: '全部项目' not in ''.join(rows))
        time.sleep(.35)
        # Clearing unread badges can move the Codex field.
        pos = screen()[-1].index('󸂀 0') + 2
        mouse(35, pos)
        wait_for(lambda rows: '会话概览' in ''.join(rows) and '待确认' in ''.join(rows)
                 and 'demo@example.org' in ''.join(rows) and 'ChatGPT Plus' in ''.join(rows))
        wait_for(lambda rows: all(label in ''.join(rows) for label in
                                  ('周剩余', '36%', '5 小时剩余', '73%', '━━', time.strftime('%m-%d %H:%M', time.localtime(reset)))))
        if len(sys.argv) == 3:
            (Path(sys.argv[2]) / 'codex-hover.ansi').write_text(run('outer', 'capture-pane', '-p', '-e'))
        mouse(35, 30, 5)
        wait_for(lambda rows: '会话概览' not in ''.join(rows))
        mouse(0, pos)
        mouse(0, pos, final='m')
        wait_for(lambda rows: '全部项目' in ''.join(rows))
        wait_for(lambda rows: '检查历史记录' in ''.join(rows) and '⣿' in ''.join(rows))
        if len(sys.argv) == 3:
            (Path(sys.argv[2]) / 'codex-detail.ansi').write_text(run('outer', 'capture-pane', '-p', '-e'))
        wait_for(lambda rows: any('Codex Workspace' in row and 'ChatGPT Plus' in row and
                                  'demo@example.org │ 订阅至 2030-01-02' in row for row in rows))
        wait_for(lambda rows: all(label in ''.join(rows) for label in
                                  ('周剩余', '36%', '5 小时剩余', '73%', time.strftime('%m-%d %H:%M', time.localtime(reset)))))
        (root / 'auth.json').write_text(json.dumps({'OPENAI_API_KEY': 'dummy-secret'}))
        wait_for(lambda rows: 'API Key' in ''.join(rows) and 'example.org' not in ''.join(rows))
        assert 'dummy-secret' not in ''.join(screen())
        wait_for(lambda rows: any(uid in line for line in rows))
        y, line = next((i, text) for i, text in enumerate(screen(), 1) if uid in text)
        x = line.index(uid) + 12
        mouse(0, x, y)
        mouse(0, x, y, 'm')
        wait_for(lambda rows: '已复制会话 ID' in ''.join(rows))
        assert run('inner', 'show-buffer') == uid
        check_popup_drag()
        keys('q')
        wait_for(lambda rows: '全部项目' not in ''.join(rows))
        run('outer', 'resize-window', '-x', '237', '-y', '43')
        wait_for(lambda rows: len(rows) == 43)
        keys('C-b', 'A')
        wait_for(lambda rows: all(text in ''.join(rows) for text in (
            '会话详情', 'preview-needle', 'preview-reply', '12.3K', '25.0%', 'test-model')))
        if len(sys.argv) == 3:
            (Path(sys.argv[2]) / 'workspace.ansi').write_text(run('outer', 'capture-pane', '-p', '-e'))
        wait_for(lambda rows: '▌ preview-reply' in ''.join(rows) and '## preview-reply' not in ''.join(rows))
        # Use pane coordinates, independent of wide CJK labels in screen text.
        px, py, pw = map(int, run('inner', 'display', '-p', '#{pane_left} #{pane_top} #{pane_width}').split())
        def click_cell(x, y):
            mouse(0, px + x + 1, py + y + 1)
            mouse(0, px + x + 1, py + y + 1, 'm')
        click_cell(pw - 14, 1)
        wait_for(lambda rows: ''.join(rows).count('今日完成') >= 2)
        keys('Escape')
        wait_for(lambda rows: ''.join(rows).count('今日完成') == 1)
        click_cell(pw - 30, 2)
        wait_for(lambda rows: '暂无会话' in ''.join(rows))
        keys('Escape')
        wait_for(lambda rows: '检查历史记录' in ''.join(rows))
        click_cell(4, 8)
        wait_for(lambda rows: '›  最近访问' in ''.join(rows))
        click_cell(4, 8)
        wait_for(lambda rows: '⌄  最近访问' in ''.join(rows))
        # Drag the internal divider independently of the popup's outer frame.
        x, y = px + 36, py + 10
        mouse(0, x, y)
        mouse(32, x + 3, y)
        mouse(32, x + 6, y)
        mouse(0, x + 6, y, 'm')
        wait_for(lambda rows: rows[py + 5].find('┬') == px + 41)
        y, line = next((i, text) for i, text in enumerate(screen(), 1) if uid in text)
        mouse(35, line.index(uid) + 5, y)
        wait_for(lambda rows: '󳃅' in ''.join(rows))
        mouse(35, px + 10, py + 7)
        wait_for(lambda rows: '󳃅' not in ''.join(rows))
        keys('b')
        wait_for(lambda rows: 'b 紧凑' in ''.join(rows))
        keys('z')
        wait_for(lambda rows: '专注阅读' in ''.join(rows) and '✓ 渲染 inline' in ''.join(rows)
                 and '│     # sample' in ''.join(rows))
        keys('Escape')
        wait_for(lambda rows: '会话详情' in ''.join(rows))
        keys('s', 'needle', 'Enter')
        wait_for(lambda rows: '搜索命中' in ''.join(rows))
        keys('Escape')
        wait_for(lambda rows: '搜索命中' not in ''.join(rows))
        keys('d')
        wait_for(lambda rows: '返回列表' in ''.join(rows))
        keys('d', 'Left', 'Down', 'r', 'example', 'Enter', 'v')
        wait_for(lambda rows: 'example' in ''.join(rows) and '󳀅' in ''.join(rows))
        keys('v', 'r', 'Enter', 'Up', 'Right', 'g')
        wait_for(lambda rows: '更早' in ''.join(rows))
        keys('g', 'i')
        wait_for(lambda rows: '全部已读' in ''.join(rows))
        keys('i', 'q')
        wait_for(lambda rows: '全部项目' not in ''.join(rows))
        run('outer', 'resize-window', '-x', '205', '-y', '24')
        wait_for(lambda rows: len(rows) == 24)
        keys('C-b', 'A')
        wait_for(lambda rows: len(rows) == 24 and '检查历史记录' in ''.join(rows))
        y = next(i for i, text in enumerate(screen(), 1) if '检查历史记录' in text)
        mouse(2, 95, y)
        mouse(2, 95, y, 'm')
        wait_for(lambda rows: '复制恢复命令' in ''.join(rows))
        menu_y = next(i for i, text in enumerate(screen(), 1) if '复制恢复命令' in text)
        mouse(0, 99, menu_y)
        mouse(0, 99, menu_y, 'm')
        wait_for(lambda rows: '已复制恢复命令' in ''.join(rows))
        assert run('inner', 'show-buffer').endswith('resume ' + uid)
        mouse(2, 23, y + 2)
        mouse(2, 23, y + 2, 'm')
        wait_for(lambda rows: '复制项目路径' in ''.join(rows) and '项目别名' in ''.join(rows))
        keys('Escape', 'Up', 'Right', 'F9')
        wait_for(lambda rows: '复制恢复命令' in ''.join(rows))
        keys('Escape')
        wait_for(lambda rows: '复制恢复命令' not in ''.join(rows))
        keys('x')
        wait_for(lambda rows: '移入回收站' in ''.join(rows) and '删除会话' in ''.join(rows))
        keys('Enter')
        wait_for(lambda rows: '移入回收站' not in ''.join(rows) and '检查历史记录' in ''.join(rows))
        keys('DC', 'Down', 'Enter')
        wait_for(lambda rows: '暂无会话' in ''.join(rows) and '已移入回收站' in ''.join(rows))
        keys('T')
        wait_for(lambda rows: '回收站 · 选择还原' in ''.join(rows))
        keys('Enter')
        wait_for(lambda rows: '已还原会话' in ''.join(rows) and '检查历史记录' in ''.join(rows))
        keys('Left', 'Down', 'x')
        wait_for(lambda rows: '全部 1 个会话' in ''.join(rows) and '删除项目' in ''.join(rows))
        keys('Down', 'Enter')
        wait_for(lambda rows: '暂无会话' in ''.join(rows) and '已移入回收站' in ''.join(rows))
        keys('T', 'Enter', 'Right')
        wait_for(lambda rows: '检查历史记录' in ''.join(rows) and '回收站 · 选择还原' not in ''.join(rows))
        assert rollout.exists() and config.is_dir()
        # Popup tab clicks should work independently of keyboard remapping.
        y, line = next((i, text) for i, text in enumerate(screen(), 1) if '本地归档' in text)
        x = line.index('全部') + 1
        mouse(0, x + 7, y)
        mouse(0, x + 7, y, 'm')
        wait_for(lambda rows: '暂无会话' in ''.join(rows))
        mouse(0, x, y)
        mouse(0, x, y, 'm')
        wait_for(lambda rows: '检查历史记录' in ''.join(rows))
        keys('/', 'no-such-session')
        wait_for(lambda rows: '没有匹配的会话' in ''.join(rows))
        keys('Escape')
        wait_for(lambda rows: '检查历史记录' in ''.join(rows))
        keys('r', 'demo', 'Enter', 'p')
        wait_for(lambda rows: 'demo' in ''.join(rows) and '󳀅' in ''.join(rows))
        keys('a')
        wait_for(lambda rows: '暂无会话' in ''.join(rows))
        keys('Tab', 'Tab')
        wait_for(lambda rows: '本地归档' in ''.join(rows) and 'demo' in ''.join(rows))
        keys('a', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab')
        wait_for(lambda rows: 'demo' in ''.join(rows))
        origin = run('inner', 'display-message', '-p', '#{window_id}')
        launcher = root / 'codex'
        launcher.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/resumed"\n')
        launcher.chmod(0o755)
        keys('Enter')
        wait_for(lambda rows: (root / 'resumed').exists())
        assert (root / 'resumed').read_text().splitlines() == ['-C', str(config), 'resume', uid]
        wait_for(lambda rows: '全部项目' not in ''.join(rows) and
                 run('inner', 'display-message', '-p', '#{window_id}') == origin)
        keys('C-b', 'A')
        wait_for(lambda rows: 'demo' in ''.join(rows))
        keys('f')
        wait_for(lambda rows: 'fork' in (root / 'resumed').read_text())
        assert (root / 'resumed').read_text().splitlines() == ['-C', str(config), 'fork', uid]
        shutil.copy('/bin/sleep', launcher)
        target = run('inner', 'new-window', '-dP', '-F', '#{pane_id}', str(launcher), '45')
        wait_for(lambda rows: '󸂀 1' in rows[-1])
        (root / 'kael-terminal/shortcuts.json').write_text('{"codex:Tab":"t"}')
        keys('C-b', 'A')
        wait_for(lambda rows: '全部项目' in ''.join(rows))
        wait_for(lambda rows: 't  视图' in ''.join(rows))
        wait_for(lambda rows: '1 / 2' in ''.join(rows))
        y = next(i for i, line in enumerate(screen(), 1) if 'demo' in line)
        mouse(65, 95, y)
        wait_for(lambda rows: '2 / 2' in ''.join(rows))
        mouse(0, 95, y)
        mouse(0, 95, y, 'm')
        wait_for(lambda rows: '1 / 2' in ''.join(rows))
        keys('t')
        wait_for(lambda rows: '窗格 ' in ''.join(rows) and '1 / 1' in ''.join(rows))
        assert target not in ''.join(screen())
        # The online pane need not occupy the former conversation's row.
        y = next(i for i, line in enumerate(screen(), 1) if '在线' in line and '窗格 ' in line)
        for _ in range(2):
            time.sleep(.09)
            mouse(0, 95, y)
            mouse(0, 95, y, 'm')
        wait_for(lambda rows: run('inner', 'display', '-p', '#{pane_id}') == target)
        run('inner', 'kill-pane', '-t', target)
        wait_for(lambda rows: '󸂀 0' in rows[-1])
        time.sleep(.35)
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
            check_popup_drag()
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
        (root / 'btop').write_text('#!/bin/sh\npwd > "$HOME/launch-dir"\n')
        (root / 'btop').chmod(0o755)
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
