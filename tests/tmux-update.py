"""Run with python3 tests/tmux-update.py /path/to/built/tmux [pre-layout-tmux]."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
binary = Path(sys.argv[1]).resolve()
legacy = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else binary
sockets = ('kael-borders', 'kael-borders-sixel')


with tempfile.TemporaryDirectory() as directory:
    home = Path(directory)
    env = dict(HOME=directory, TMUX_TMPDIR=directory, PATH='/usr/bin:/bin',
               LANG='C.UTF-8', SHELL='/bin/bash', XDG_CONFIG_HOME=str(home / 'user config'))

    def run(*args):
        return subprocess.check_output(args, cwd=ROOT, env=env, text=True, timeout=20)

    def tm(name, *args):
        return run(binary, '-N', '-L', name, *args)

    def update(*args):
        return run('./update.sh', '--local', '--no-tui', *args)

    run('./install.sh', '--headless')
    installed = home / '.local/share/kael-terminal/bin/tmux'
    shutil.copy2(binary, installed)
    status = Path(env['XDG_CONFIG_HOME']) / 'tmux/status.conf'
    old = home / 'old.conf'
    old.write_text('\n'.join(line for line in status.read_text().splitlines()
                             if 'Control5 ' not in line and 'Control6 ' not in line
                             and '--hover memory' not in line and '--hover disk' not in line
                             and '--hover clock' not in line and '--hover host' not in line
                             and '--hover load' not in line) + '\n')
    old.write_text(old.read_text().replace('/usr/bin/python3 -S ', 'python3 ')
                   .replace('/tmux/status_client.py', '/tmux/status.py'))
    started = {}
    try:
        for socket, exe in zip(sockets, (legacy, binary)):
            run(exe, '-L', socket, '-f', old, 'new-session', '-ds', 'work', 'bash --norc')
            started[socket] = tm(socket, 'display', '-p', '#{pid}:#{pane_id}')
            tm(socket, 'set', '-g', '@kael-window-preview', 'off')
            assert not tm(socket, 'show', '-gqv', '@kael-clock-preview')
        tm(sockets[0], 'bind-key', '-n', 'MouseDown1Control5', 'display-message', 'custom')
        tm(sockets[0], 'set', '-g', '@kael-load-preview', 'custom')
        tm(sockets[0], 'set', '-g', '@status-cli', 'custom')
        assert '状态栏' in update('--dry-run')
        assert not tm(sockets[1], 'show', '-gqv', '@kael-clock-preview')
        result = update()
        assert result.count('已补齐') == 2, result
        assert '独立窗格布局' not in result and '重启 Tabby' not in result, result
        if b'@kael-memory-preview' not in legacy.read_bytes():
            assert '仍在运行旧版' in result, result
        for socket in sockets:
            assert tm(socket, 'display', '-p', '#{pid}:#{pane_id}') == started[socket]
            assert tm(socket, 'show', '-gqv', '@kael-window-preview').strip() == 'off'
            assert 'status_client.py' in tm(socket, 'show', '-gqv', '@status-right-job')
            if socket == sockets[0]:
                assert tm(socket, 'show', '-gqv', '@status-cli').strip() == 'custom'
            bindings = tm(socket, 'list-keys', '-T', 'root')
            for key in ('MouseDown1Control5', 'MouseDown3Control5', 'MouseDown1Control6', 'MouseDown3Control6'):
                assert key in bindings
            for kind in ('memory', 'disk', 'load', 'host', 'clock'):
                value = tm(socket, 'show', '-gqv', f'@kael-{kind}-preview').strip()
                if socket == sockets[0] and kind == 'load':
                    assert value == 'custom'
                else:
                    assert '--hover ' + kind in value
        assert 'custom' in tm(sockets[0], 'list-keys', '-T', 'root', 'MouseDown1Control5')
        assert '已补齐' not in update()
        desktop = update('--terminal=tabby')
        assert '重启 Tabby' in desktop and '重建' not in desktop, desktop
        if b'\033]7759;1;' not in legacy.read_bytes():
            assert '仍在运行旧版 tmux' in desktop and '独立窗格布局' in desktop, desktop
        elif b'\033]7761;1;' not in legacy.read_bytes() or b'\033]7760;?' not in legacy.read_bytes():
            assert '仍在运行旧版 tmux' in desktop and '本地边框动画与拖动预览' in desktop, desktop
        else:
            assert '仍在运行旧版 tmux' not in desktop, desktop
        assert '重启 Tabby' not in update()
        for socket in sockets:
            assert tm(socket, 'display', '-p', '#{pid}:#{pane_id}') == started[socket]
        tm(sockets[1], 'unbind-key', '-n', 'MouseDown1Control6')
        status.write_text(status.read_text() + '# user modification\n')
        assert '未热加载' in update()
        assert 'MouseDown1Control6' not in tm(sockets[1], 'list-keys', '-T', 'root')
        assert status.read_text().endswith('# user modification\n')
    finally:
        for socket in started:
            tm(socket, 'kill-server')
