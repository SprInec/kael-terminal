import fcntl
import json
import pty
import select
import struct
import termios
import time
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'config/tmux/shortcuts.py'
keys = runpy.run_path(str(SCRIPT))


class Shortcuts(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.directory = Path(folder.name)
        self.env = dict(os.environ, XDG_CONFIG_HOME=folder.name)
        self.env.pop('TMUX', None)
        self.file = self.directory / 'kael-terminal/shortcuts.json'
        self.file.parent.mkdir()
        (self.directory / 'tmux').symlink_to(SCRIPT.parent)

    def test_key_page_wordmark_and_selection(self):
        env = dict(self.env, TERM='xterm-256color', COLORTERM='truecolor')
        env.pop('NO_COLOR', None)
        env.pop('KAEL_NO_MOTION', None)
        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 22, 96, 0, 0))
        with subprocess.Popen([ROOT / 'bin/kael', '--keys'], env=env, stdin=slave,
                              stdout=slave, stderr=slave) as proc:
            try:
                def wait_for(marker):
                    deadline = time.monotonic() + 5
                    data = bytearray()
                    while marker not in data and time.monotonic() < deadline:
                        if select.select([master], [], [], 0.1)[0]:
                            data.extend(os.read(master, 65536))
                    self.assertIn(marker, data, data[-200:])
                    return data

                frame = wait_for('s 保存'.encode())
                self.assertIn(b'KEY BINDINGS', frame)
                self.assertIn('D 直达'.encode(), frame)
                self.assertIn('⣿'.encode(), frame)
                self.assertIn(b'48;2;56;70;39', frame)
                os.write(master, b'j')
                self.assertIn(b'48;2;56;70;39', wait_for('向上分屏'.encode()))
                os.write(master, b'D')
                wait_for('‹ 直达 ›'.encode())
                os.write(master, '/新建窗口\neF6\ns'.encode())
                wait_for('已保存'.encode())
                self.assertEqual(json.loads(self.file.read_text()), {'root:prefix:c': 'F6'})
                os.write(master, b'rs')
                wait_for('已保存'.encode())
                self.assertEqual(json.loads(self.file.read_text()), {})
                os.write(master, b'X')
                wait_for('‹ Codex 会话 ›'.encode())
                os.write(master, '/新建会话\neN\ns'.encode())
                wait_for('已保存'.encode())
                self.assertEqual(json.loads(self.file.read_text()), {'codex:n': 'N'})
                os.write(master, b'q')
                self.assertEqual(proc.wait(timeout=3), 0)
            finally:
                if proc.poll() is None:
                    proc.kill()

    def test_sync(self):
        self.file.write_text(
            json.dumps({'leader:C-b': 'C-g', 'root:C-w': 'F3', 'prefix:c': 'v', 'root:prefix:c': 'F6', 'kael:q': 'Q'})
        )
        result = subprocess.check_output([ROOT / 'bin/kael', '--list', 'tmux'], env=self.env, text=True)
        for phrase in ('Ctrl+G 再按 v 新建', 'F3  向上分屏', '窗口 · v  新建窗口', '直达 · 无需前缀 · F6  新建窗口'):
            self.assertIn(phrase, result)
        self.assertEqual(keys['kael_key']('Q', {'kael:q': 'Q'}), 'q')
        self.assertIsNone(keys['kael_key']('q', {'kael:q': 'Q'}))

    def applications(self):
        from unittest.mock import patch

        env = dict(
            self.env,
            XDG_CACHE_HOME=str(self.directory),
            XDG_DATA_HOME=str(self.directory),
            TABBY_CONFIG_DIRECTORY=str(self.directory / 'tabby'),
            YAZI_CONFIG_HOME=str(self.directory / 'yazi'),
        )
        with patch.dict(os.environ, env):
            module = runpy.run_path(str(SCRIPT))
        return module, module['apps']['Applications'](module['load']())

    def test_applications(self):
        import yaml

        tabby = self.directory / 'tabby/config.yaml'
        tabby.parent.mkdir()
        tabby.write_text(
            'version: 8\nhotkeys:\n  new-tab: [Ctrl-Shift-T]\n  plugin:\n    run: []\nappearance:\n  theme: light # keep\n'
        )
        yazi = self.directory / 'yazi/keymap.toml'
        yazi.parent.mkdir()
        base = '[[mgr.prepend_keymap]]\non = ["t", "s"]\nrun = "plugin projects save"\n'
        yazi.write_text(base)
        s, a = self.applications()
        changes = {
            'tabby:new-tab:Ctrl-Shift-T': 'Ctrl-Shift-F12',
            'tabby:plugin/run:': 'Alt-K',
            'yazi:mgr:t s': 'g S',
            'zsh:emacs:^A': '^[OP',
            'zsh:menu:^F': '^K',
        }
        self.assertFalse(a.warnings)
        s['validate'](changes, a.actions)
        s['save'](changes, {}, False, a)
        self.assertIn('theme: light # keep', tabby.read_text())
        self.assertEqual(yaml.safe_load(tabby.read_text())['hotkeys']['plugin']['run'], ['Alt-K'])
        self.assertIn('on = ["g", "S"]', yazi.read_text())
        self.assertTrue(yazi.read_text().endswith(base))
        if shutil.which('zsh'):
            result = subprocess.check_output(
                [
                    'zsh',
                    '-fc',
                    r'''bindkey -e
source "$XDG_CONFIG_HOME/kael-terminal/keys.zsh"
bindkey "^[OP"
key=$'\013'
_kael_translate_menu_key
[[ $key = $'\006' ]]''',
                ],
                env=self.env,
                text=True,
            )
            self.assertIn('beginning-of-line', result)
        s, a = self.applications()
        s['save']({}, changes, False, a)
        self.assertEqual(yazi.read_text(), base)
        self.assertEqual(yaml.safe_load(tabby.read_text())['hotkeys']['new-tab'], ['Ctrl-Shift-T'])
        self.assertEqual(yaml.safe_load(tabby.read_text())['hotkeys']['plugin']['run'], [])

    @unittest.skipUnless(shutil.which('nvim'), 'Neovim required')
    def test_neovim_callback(self):
        config = self.directory / 'nvim'
        (config / 'after/plugin').mkdir(parents=True)
        shutil.copy(ROOT / 'config/nvim/after/plugin/kael-keys.lua', config / 'after/plugin')
        (config / 'init.lua').write_text(
            'vim.g.mapleader=" "\nvim.keymap.set("n","<leader>gg",function() vim.g.works=1 end,{desc="Gitoui"})\n'
        )
        self.file.write_text(json.dumps({'nvim:n:<leader>gg': '<F6>'}))
        env = dict(
            self.env,
            XDG_CACHE_HOME=str(self.directory),
            XDG_DATA_HOME=str(self.directory),
            XDG_STATE_HOME=str(self.directory),
        )
        script = """lua vim.defer_fn(function()
          local new=vim.fn.maparg("<F6>","n",false,true)
          if not new.callback or vim.fn.maparg("<leader>gg","n")~="" then vim.cmd("cq") end
          new.callback()
          vim.cmd(vim.g.works==1 and "qa!" or "cq")
        end,100)"""
        subprocess.run(['nvim', '--headless', '-i', 'NONE', '-c', script], check=True, env=env, timeout=5)

    def test_native_help(self):
        self.file.write_text(
            json.dumps(
                {
                    'nvim:n:<leader>gg': '<F6>',
                    'yazi:mgr:q': '<F9>',
                    'tabby:settings:Ctrl-,': 'Alt-K',
                    'zsh:emacs:^R': '^K',
                }
            )
        )
        result = subprocess.check_output([ROOT / 'bin/kael', '--list'], text=True, env=self.env)
        for phrase in ('<F6> 打开 Gitoui', '<F9> 退出并切换目录', 'Alt-K 打开设置', '^K 历史搜索'):
            self.assertIn(phrase, result)

    def test_codex_sessions_keys(self):
        actions = keys['inventory'](False)
        for name in ('prefix:A', 'root:prefix:A'):
            self.assertIn(name, actions)
            self.assertEqual(keys['title'](name, actions), 'Codex 项目与会话')
        settings = {'prefix:A': 'F9', 'root:prefix:A': 'F10', 'codex:n': 'N'}
        keys['validate'](settings, actions)
        self.assertEqual(keys['kael_key']('N', settings, 'codex'), 'n')
        self.assertIsNone(keys['kael_key']('n', settings, 'codex'))
        self.file.write_text(json.dumps(settings))
        result = subprocess.check_output([ROOT / 'bin/kael', '--list', 'tmux'], env=self.env, text=True)
        for phrase in ('会话 · F9  Codex 项目与会话', '直达 · 无需前缀 · F10  Codex 项目与会话', 'Codex 会话 · N  新建会话'):
            self.assertIn(phrase, result)
        with self.assertRaises(ValueError):
            keys['validate']({'codex:n': 'p'}, actions)

    def test_direct_slots(self):
        actions = keys['inventory'](False)
        name = 'root:prefix:c'
        self.assertIn(name, actions)
        self.assertEqual(keys['parts'](name), ('root', ''))
        self.assertEqual(keys['title'](name, actions), '新建窗口')
        self.assertNotIn('root:prefix:Up', actions)
        self.assertEqual(actions['root:prefix:Space'], actions['prefix:Space'])
        keys['validate']({name: 'F6', 'prefix:c': 'F6'}, actions)
        for changes in ({name: 'C-b'}, {name: 'C-w'}, {name: 'a'},
                        {name: 'F6', 'root:prefix:z': 'F6'}, {name: 'F6', 'kael:q': 'F6'}):
            with self.assertRaises(ValueError):
                keys['validate'](changes, actions)

    def test_validation(self):
        for key in ('C-b', 'C-w', 'a'):
            with self.assertRaises(ValueError):
                keys['validate']({'root:C-q': key}, ['leader:C-b', 'root:C-w', 'root:C-q'])

    @unittest.skipUnless(os.getenv('KAEL_TEST_TMUX') and shutil.which('tmux'), 'requires tmux socket')
    def test_real_server(self):
        socket = str(self.directory / 's')
        conf = self.directory / 'base'
        conf.write_text(
            (SCRIPT.parent / 'tmux.conf')
            .read_text()
            .replace('@@TMUX_STATUS@@', str(SCRIPT.parent / 'status.conf'))
            .replace('@@TMUX_SESSIONX@@', 'true')
            .replace('@@ZSH@@', '/bin/bash')
        )

        def run(*args):
            return subprocess.check_output(
                ['tmux', '-S', socket, '-f', str(conf), *args], text=True, env=self.env, timeout=5
            )

        def apply():
            subprocess.run(['python3', SCRIPT, '--apply', socket], check=True, env=self.env, timeout=5)

        self.file.write_text(
            json.dumps(
                {
                    'leader:C-b': 'C-g',
                    'root:C-w': 'F3',
                    'prefix:c': 'v',
                    'root:prefix:c': 'F6',
                    'root:prefix:z': 'F7',
                    'prefix:z': '',
                    'root:prefix:1': 'F8',
                    'prefix:A': 'F9',
                    'root:prefix:A': 'F10',
                    'prefix:%': 'F4',
                    'copy-mode-vi:j': 'F5',
                }
            )
        )
        run('new', '-d')
        self.addCleanup(run, 'kill-server')
        run('source-file', str(conf))
        self.assertEqual(run('show', '-gv', 'prefix').strip(), 'C-g')
        saved = keys['bindings'](run('list-keys'))
        self.assertNotIn('prefix:c', saved)
        self.assertIn('split-window', saved['root:F3'][1])
        self.assertIn('new-window', saved['prefix:v'][1])
        self.assertIn('cursor-down', saved['copy-mode-vi:F5'][1])
        self.assertIn('split-window', saved['prefix:F4'][1])
        self.assertEqual(saved['root:F6'], saved['prefix:v'])
        self.assertNotIn('prefix:z', saved)
        self.assertIn('resize-pane', saved['root:F7'][1])
        self.assertEqual(saved['root:F8'], saved['prefix:1'])
        self.assertEqual(saved['root:F10'], saved['prefix:F9'])
        self.assertIn('codex_sessions.py', saved['prefix:F9'][1])
        self.file.write_text(json.dumps({'root:prefix:c': 'F7'}))
        apply()
        changed = keys['bindings'](run('list-keys'))
        self.assertNotIn('root:F6', changed)
        self.assertEqual(changed['root:F7'], changed['prefix:c'])
        self.file.write_text('{}')
        apply()
        restored = keys['bindings'](run('list-keys'))
        self.assertNotIn('root:F3', restored)
        self.assertNotIn('root:F7', restored)
        self.assertIn('codex_sessions.py', restored['prefix:A'][1])
        self.assertNotIn('root:F10', restored)
        self.assertIn('resize-pane', restored['prefix:z'][1])
        self.assertIn('new-window', restored['prefix:c'][1])
        self.assertIn('split-window', restored['prefix:%'][1])


if __name__ == '__main__':
    unittest.main()
