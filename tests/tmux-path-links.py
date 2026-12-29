"""Run with python3 tests/tmux-path-links.py /path/to/kael-tmux-binary."""
import os
import re
import shlex
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

repo = Path(__file__).resolve().parents[1]
binary = str(Path(sys.argv[1]).resolve())


def tm(server, *args):
    return subprocess.check_output([binary, '-S', str(root / server), '-f', '/dev/null', *args],
                                   env=env, text=True).rstrip()


def wait_for(predicate):
    for _ in range(80):
        if predicate():
            return
        time.sleep(.04)
    raise AssertionError(tm('outer', 'capture-pane', '-p') + '\n' + tm('inner', 'show-messages'))


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    env = dict(os.environ, HOME=tmp, XDG_CONFIG_HOME=tmp, XDG_STATE_HOME=tmp,
               XDG_DATA_HOME=tmp, TABBY_CONFIG_DIRECTORY=tmp + '/tabby', KAEL_TMUX_BIN=binary,
               LC_ALL='C.UTF-8', SHELL='/bin/bash', PATH=tmp + ':' + os.environ['PATH'])
    env.pop('TMUX', None)
    subprocess.run([repo / 'install.sh', '--no-tui', '--only', 'path-links'], env=env, check=True)
    conf = (root / 'tmux/independent-borders.conf').read_text()
    helper = next(line for line in conf.splitlines() if line.startswith('set -g @kael-codex-path-helper '))
    focus = [line for line in conf.splitlines() if line.startswith('bind-key -T root C-M-Mouse') and '1Pane' in line]
    (root / 'bindings').write_text('\n'.join(['set -g mouse on', helper, *focus, '']))
    for name in ('xdg-open', 'nvim'):
        exe = root / name
        exe.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/' + name + '.args"\n')
        exe.chmod(0o755)
    # Exercise actual editor line positioning without loading user plugins.
    if editor_binary := shutil.which('nvim'):
        env['TEST_NVIM'] = editor_binary
        (root / 'check.vim').write_text(
            """call writefile([expand('%:p'), string(line('.')), getcwd()], $HOME .. '/opened')
qa!
""")
        with (root / 'nvim').open('a') as wrapper:
            wrapper.write('exec "$TEST_NVIM" -u NONE -i NONE -n --cmd "autocmd VimEnter * source $HOME/check.vim" "$@"\n')
    # Real foreground executable names, without starting a network client.
    shutil.copy2('/bin/cat', root / 'codex')
    project = root / 'project #1'
    project.mkdir()
    (project / 'main.cpp').write_text('test\n' * 150)
    (project / "图 '1.png").touch()
    (project / 'output').mkdir()
    try:
        tm('inner', 'new', '-d', '-x', '120', '-y', '24', '-c', str(project),
           '/bin/sh', '-c', 'echo "codex ./output/ main.cpp:128"; exec /bin/cat')
        tm('inner', 'select-pane', '-T', 'codex')
        tm('inner', 'set', '-gw', 'pane-border-type', 'separate')
        tm('inner', 'set', '-gw', 'pane-border-compact', 'on')
        tm('inner', 'source-file', str(root / 'bindings'))
        pane = tm('inner', 'split-window', '-dhP', '-F', '#{pane_id}', '-c', str(project),
                  sys.executable, '-c', '''import os; print("测试：main.cpp:128 \\"图 '1.png\\" ./output/ missing.png", flush=True); os.execlp("codex", "codex")''')
        tm('outer', 'new', '-d', '-x', '120', '-y', '24', 'bash --norc')
        tm('outer', 'pipe-pane', '-O', 'cat > "$HOME/frames"')
        attach = shlex.join(['env', '-u', 'TMUX', binary, '-S', str(root / 'inner'), 'attach'])
        tm('outer', 'send-keys', 'exec ' + attach, 'Enter')
        wait_for(lambda: '测试' in tm('outer', 'capture-pane', '-p'))
        left, top, width = map(int, tm('inner', 'display', '-pt', pane,
                                      '#{pane_left} #{pane_top} #{pane_width}').split())

        def click(col, row=top):
            coords = f';{left + col + 1};{row + 1}'
            tm('outer', 'send-keys', '-l', ''.join(
                f'\033[<{button}{coords}M\033[<{button}{coords}m' for button in (24, 28)))

        def flags(x, y):
            pattern = rb'\x1b\]7757;%d;%d;1;(\d+);' % (x, y)
            found = re.findall(pattern, (root / 'frames').read_bytes())
            return int(found[-1]) if found else 0

        wait_for(lambda: flags(left - 1, top) & 16 and flags(left + width, top) & 8)
        assert not flags(left - 1, top) & 8
        # The other pane has a misleading title, identical cwd and valid paths.
        click(10 - left)
        click(19 - left)
        time.sleep(.2)
        assert not (root / 'xdg-open.args').exists() and not (root / 'nvim.args').exists()
        # A path-shaped token captures the click even if no file exists.
        assert tm('inner', 'display', '-p', '#{pane_id}') != pane
        click(44)
        wait_for(lambda: tm('inner', 'display', '-p', '#{pane_id}') == pane)
        click(9)
        editor = root / 'nvim.args'
        wait_for(editor.exists)
        assert editor.read_text().splitlines() == ['+128', '--', str(project / 'main.cpp')]
        if editor_binary:
            opened = root / 'opened'
            wait_for(opened.exists)
            assert opened.read_text().splitlines() == [str(project / 'main.cpp'), '128', str(project)], opened.read_text()
        wait_for(lambda: not tm("inner", "display", "-p", "#{window_modal_pane}"))
        click(21)
        opener = root / 'xdg-open.args'
        wait_for(opener.exists)
        assert opener.read_text().strip() == str(project / "图 '1.png")
        opener.unlink()
        click(34)
        wait_for(opener.exists)
        assert opener.read_text().strip() == str(project / 'output')
        opener.unlink()
        click(44)
        time.sleep(.25)
        assert not opener.exists()
        editor.unlink()
        if editor_binary:
            opened.unlink()

        # A key binding starts the modal on the attached client, blocking
        # its normal command queue until the original panel exits.
        popup = root / 'panel'
        popup.write_text('#!/bin/sh\ncd "$HOME/project #1"\necho "弹窗：main.cpp:128 ./output/ missing.png"\nexec codex\n')
        popup.chmod(0o755)
        tm('inner', 'bind', '-n', 'F8', 'display-popup', '-E', '-w', '75%', '-h', '65%', str(popup))
        tm('outer', 'send-keys', 'F8')
        wait_for(lambda: '弹窗' in tm('outer', 'capture-pane', '-p'))
        def modal():
            return tm('inner', 'display', '-p', '#{window_modal_pane}')
        parent = modal()
        assert parent
        left, top = map(int, tm('inner', 'display', '-pt', parent, '#{pane_left} #{pane_top}').split())
        wait_for(lambda: flags(left - 1, top) & 16)
        click(22, top)
        wait_for(opener.exists)
        assert opener.read_text().strip() == str(project / 'output')
        assert modal() == parent
        click(10, top)
        wait_for(editor.exists)
        assert editor.read_text().splitlines() == ['+128', '--', str(project / 'main.cpp')]
        if editor_binary:
            wait_for(opened.exists)
            assert opened.read_text().splitlines() == [str(project / 'main.cpp'), '128', str(project)]
        wait_for(lambda: modal() == parent)
        tm('outer', 'send-keys', 'C-d')
        wait_for(lambda: not modal())

        # Non-modal floating panes accept rapid clicks and wide characters.
        opener.unlink()
        floating = tm('inner', 'new-pane', '-P', '-F', '#{pane_id}', '-x', '60', '-y', '10',
                      '-c', str(project), sys.executable, '-c',
                      r"""import os; print('浮动：\"图 \'1.png\" ./output/', flush=True); os.execlp("codex", "codex")""")
        wait_for(lambda: '浮动' in tm('outer', 'capture-pane', '-p'))
        left, top = map(int, tm('inner', 'display', '-pt', floating, '#{pane_left} #{pane_top}').split())
        wait_for(lambda: flags(left - 1, top) & 16)
        click(8, top)  # second cell of 图
        wait_for(opener.exists)
        assert opener.read_text().strip() == str(project / "图 '1.png")
        opener.unlink()
        click(20, top)
        wait_for(opener.exists)
        assert opener.read_text().strip() == str(project / 'output')
        opener.unlink()
        tm('inner', 'respawn-pane', '-k', '-t', floating, '-c', str(project),
           '/bin/sh', '-c', 'echo "ordinary ./output/"; exec /bin/cat')
        wait_for(lambda: 'ordinary' in tm('outer', 'capture-pane', '-p'))
        click(13, top)
        wait_for(lambda: flags(left - 1, top) & 4 and not flags(left - 1, top) & 16)
        click(13, top)
        time.sleep(.2)
        assert not opener.exists()
        tm('inner', 'kill-pane', '-t', floating)
    finally:
        for server in ('outer', 'inner'):
            if (root / server).exists():
                tm(server, 'kill-server')
