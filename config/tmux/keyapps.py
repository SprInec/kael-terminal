"""Native key formats and narrow, reversible edits for Kael applications."""

import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import tempfile

CONFIG = Path(os.getenv('XDG_CONFIG_HOME') or Path.home() / '.config')
DATA = Path(os.getenv('XDG_DATA_HOME') or Path.home() / '.local/share')
CACHE = Path(os.getenv('XDG_CACHE_HOME') or Path.home() / '.cache') / 'kael-terminal'
TABBY = Path(os.getenv('TABBY_CONFIG_DIRECTORY') or CONFIG / 'tabby') / 'config.yaml'
YAZI = Path(os.getenv('YAZI_CONFIG_HOME') or CONFIG / 'yazi') / 'keymap.toml'
ZSH = CONFIG / 'kael-terminal/keys.zsh'
APPS = {'tabby': 'Tabby', 'zsh': 'Zsh', 'nvim': 'Neovim', 'yazi': 'Yazi'}
EXAMPLES = {
    'tabby': 'Ctrl-Shift-K  ·  多键用 | 分隔',
    'zsh': '^X^K 或 ^[g',
    'nvim': '<leader>gg 或 <C-k>',
    'yazi': 'g g 或 <C-k>',
}
BEGIN = '# >>> kael shortcuts >>>\n'
END = '# <<< kael shortcuts <<<\n'
BLOCK = re.compile(r'^hotkeys:[^\n]*\n(?:[ \t]+[^\n]*\n|\n)*', re.M)


def native(app, key):
    if not key:
        return ''
    if app == 'tabby':
        if key.startswith(('C-', 'M-')):
            return ('Ctrl-' if key[0] == 'C' else 'Alt-') + key[2:].upper()
        return {'BTab': 'Shift-Tab', 'PPage': 'PageUp', 'NPage': 'PageDown'}.get(
            key, key.upper() if len(key) == 1 else key
        )
    if app == 'zsh':
        if key.startswith('C-'):
            return '^' + key[2].upper()
        if key.startswith('M-'):
            return '^[' + key[2:]
        return {
            'Tab': '^I',
            'Enter': '^M',
            'Space': ' ',
            'Up': '^[[A',
            'Down': '^[[B',
            'Right': '^[[C',
            'Left': '^[[D',
            'Home': '^[[H',
            'End': '^[[F',
            'BTab': '^[[Z',
            'NPage': '^[[6~',
            'PPage': '^[[5~',
            **{f'F{i}': '^[O' + v for i, v in enumerate('PQRS', 1)},
            **{f'F{i}': f'^[[{v}~' for i, v in enumerate([15, 17, 18, 19, 20, 21, 23, 24], 5)},
        }.get(key, key)
    if app == 'yazi' and key.startswith('M-'):
        key = 'A-' + key[2:]
    return (
        key
        if len(key) == 1
        else '<'
        + {
            'PPage': 'PageUp',
            'NPage': 'PageDown',
            'BTab': 'S-Tab',
            'Enter': 'CR' if app == 'nvim' else 'Enter',
        }.get(key, key)
        + '>'
    )


def original_key(name):
    return name.split(':', 2)[2]


def validate(app, key):
    if len(key) > 160 or not key.isprintable():
        raise ValueError('按键格式错误')
    if app == 'tabby':
        if any(
            not re.fullmatch(r'(?:(?:Ctrl|Alt|Shift|Meta|⌘)-)+(?:[!-~]|\w+)|F\d{1,2}', k.strip())
            for k in key.split('|')
        ):
            raise ValueError('Tabby 请使用 Ctrl-Shift-K 或 F8 等组合键')
    if app == 'yazi' and any(len(k) > 1 and not re.fullmatch('<[^ <>]+>', k) for k in key.split(' ')):
        raise ValueError('Yazi 连续按键请用空格分隔，例如 g g')
    if app == 'zsh' and len(key) == 1:
        raise ValueError('Zsh 请使用 Ctrl、Alt 或功能键，以免拦截输入')


def yazi_maps(text):
    try:
        import tomllib
    except ImportError:
        import tomli as tomllib
    builtin = {}
    binary = shutil.which('yazi')
    if binary:
        # The standalone Yazi executable embeds the version-matched TOML preset.
        raw = Path(binary).read_bytes()
        start = raw.find(b'[mgr]', raw.find(b'schemas/keymap.json'))
        end = raw.find(b'\n]', raw.find(b'[help]', start))
        if start >= 0 and end > start:
            try:
                builtin = tomllib.loads(raw[start : end + 2].decode())
            except ValueError:
                pass
    custom = tomllib.loads(text)
    for mode in sorted(builtin.keys() | custom.keys(), key=lambda m: (m != 'mgr', m)):
        local = custom.get(mode, {})
        rows = (
            local.get('prepend_keymap', [])
            + local.get('keymap', builtin.get(mode, {}).get('keymap', []))
            + local.get('append_keymap', [])
        )
        for row in rows:
            key = row['on']
            if isinstance(key, list):
                key = ' '.join(key)
            yield 'yazi:' + mode + ':' + key, row


def tabby_items(data, prefix=''):
    for name, value in data.items():
        path = prefix + name
        if isinstance(value, dict):
            yield from tabby_items(value, path + '/')
        elif isinstance(value, list) and all(isinstance(k, str) for k in value):
            yield path, value


def read(path):
    return path.read_text() if path.is_file() else ''


MENU = {
    '^F': '切换模糊匹配',
    '^U': '清空筛选',
    '^Y': '复制候选',
    '^R': '刷新候选',
    '^@': '标记',
    '^_': '切换预览',
    '?': '帮助',
    '^I': '下一候选',
    '^[[Z': '上一候选',
    '^M': '确认填入',
    '^[[A': '上移',
    '^[[B': '下移',
    '^[[C': '进入',
    '^[[D': '上级',
    '^[[5~': '上一页',
    '^[[6~': '下一页',
    '^[[H': '首项',
    '^[[F': '末项',
    '^N': '向下',
    '^P': '向上',
    '^G': '取消',
}


def menu_code(key):
    if key == '?':
        return '?'
    if not re.fullmatch(r'\^[A-Z@_]|\^\[(?:\[[A-Z]|\[\d{1,2}~|O[P-S]|[a-z0-9])', key):
        raise ValueError('补全菜单请使用 Ctrl、Alt 或功能键')
    return "$'" + ''.join(f'\\x{i:02x}' for i in [ord(key[1]) & 31, *map(ord, key[2:])]) + "'"


def menu_function(settings):
    cases = []
    blocked = []
    for source in MENU:
        dest = settings.get('zsh:menu:' + source, source)
        if dest != source:
            if dest:
                cases.append(f'    {menu_code(dest)}) key={menu_code(source)} ;;')
            blocked.append(f'    {shlex.quote(source) if source=="?" else menu_code(source)}) return 1 ;;')
    if not blocked:
        return []
    return ['_kael_translate_menu_key() {', '  case $key in', *cases, *blocked, '  esac', '  return 0', '}']


class Applications:
    def __init__(self, settings):
        self.actions = {}
        self.warnings = []
        self.yazi = {}
        self.tabby = {}
        self.sources = {}
        for app, fn in [
            ('zsh', self.shell),
            ('nvim', self.nvim),
            ('tabby', self.desktop),
            ('yazi', self.files),
        ]:
            try:
                fn(settings)
            except (OSError, ValueError, ImportError, KeyError, subprocess.SubprocessError) as error:
                self.warnings.append(f'{APPS[app]} · {error}')

    def desktop(self, settings):
        import yaml

        self.sources[TABBY] = read(TABBY)
        match = BLOCK.search(self.sources[TABBY])
        if not match:
            return
        try:
            self.tabby = yaml.safe_load(match[0])['hotkeys']
            if not isinstance(self.tabby, dict):
                raise ValueError('hotkeys 不是映射表')
        except yaml.YAMLError as error:
            raise ValueError('无法解析 hotkeys') from error
        old = {n.split(':', 2)[1]: n for n in settings if n.startswith('tabby:')}
        common = {
            'new-tab': '新建标签',
            'close-tab': '关闭标签',
            'new-window': '新建窗口',
            'settings': '打开设置',
            'copy': '复制',
            'paste': '粘贴',
            'search': '搜索',
            'next-tab': '下一标签',
            'previous-tab': '上一标签',
            'toggle-window': '显示 / 隐藏窗口',
        }
        for path, values in sorted(tabby_items(self.tabby), key=lambda row: row[0] not in common):
            name = old.get(path, 'tabby:' + path + ':' + ' | '.join(values))
            self.actions[name] = [False, (common[path] + ' · ' if path in common else '') + path]

    def files(self, settings):
        self.sources[YAZI] = read(YAZI)
        self.base = self.sources[YAZI]
        if BEGIN in self.base:
            if END not in self.base:
                raise ValueError('快捷键区块不完整')
            self.base = self.base.split(BEGIN, 1)[0] + self.base.split(END, 1)[1]
        for name, row in yazi_maps(self.base):
            self.yazi.setdefault(name, row)
            self.actions.setdefault(
                name, [False, name.split(':')[1] + ' · ' + row.get('desc', str(row['run']))]
            )

    def shell(self, settings):
        self.sources[ZSH] = read(ZSH)
        text = read(CACHE / 'zsh-keys')
        cached = bool(text)
        if not text and shutil.which('zsh'):
            text = subprocess.check_output(
                ['zsh', '-fc', 'bindkey -e; bindkey -M emacs'], text=True, timeout=2
            )
        for key, desc in MENU.items():
            self.actions['zsh:menu:' + key] = [False, '补全菜单 · ' + desc]
        mode = 'emacs'
        for line in text.splitlines():
            if line in ('emacs', 'menuselect', 'viins', 'vicmd'):
                mode = line
                continue
            match = re.fullmatch(r'"((?:[^"\\]|\\.)+)" ([\w.-]+)', line)
            if match and match[2] != 'self-insert':
                self.actions['zsh:' + mode + ':' + match[1]] = [False, mode + ' · ' + match[2]]
        for key, widget in [('^I', 'kael-tab'), ('^R', 'atuin-search'), ('^T', 'fzf-file-widget')]:
            if not cached:
                self.actions['zsh:emacs:' + key] = [False, widget]

    def nvim(self, settings):
        cache = read(CACHE / 'nvim-keys.json')
        if cache:
            for mode, key, desc in json.loads(cache):
                self.actions[f'nvim:{mode}:{key}'] = [False, mode + ' · ' + desc]
            return
        # Seed the list before the first launch. Neovim subsequently publishes
        # its actual global maps including lazy-loaded plugin callbacks.
        lua = read(DATA / 'nvim/lazy/LazyVim/lua/lazyvim/config/keymaps.lua')
        for mode, key, desc in re.findall(r'^map\("([nixotvsc])", "([^"]+)".*?desc = "([^"]+)"', lua, re.M):
            self.actions[f'nvim:{mode}:{key}'] = [False, mode + ' · ' + desc]
        for key, desc in [('gg', 'Gitoui (Root Dir)'), ('gG', 'Gitoui (cwd)')]:
            self.actions['nvim:n:<leader>' + key] = [False, desc]

    def render(self, settings, original):
        changed = {n for n in settings.keys() | original.keys() if settings.get(n) != original.get(n)}
        apps = {n.split(':')[0] for n in changed}
        for n in changed:
            if n.split(':')[0] in APPS and n not in self.actions:
                raise ValueError('无法读取原操作 · ' + n)
        files = {}
        if 'tabby' in apps:
            import yaml
            import copy

            data = copy.deepcopy(self.tabby)
            for path, values in tabby_items(data):
                for n in settings.keys() | original.keys():
                    if n.startswith('tabby:' + path + ':'):
                        key = settings.get(n, original_key(n))
                        values[:] = [k.strip() for k in key.split('|') if k.strip()]
            block = yaml.safe_dump({'hotkeys': data}, sort_keys=False, allow_unicode=True)
            files[TABBY] = BLOCK.sub(lambda m: block, self.sources[TABBY], count=1)
        if 'yazi' in apps:
            lines = []
            moved = {n: k for n, k in settings.items() if n.startswith('yazi:')}
            occupied = set()
            for name, key in moved.items():
                if not key:
                    continue
                mode = name.split(':')[1]
                occupied.add((mode, key))
                row = self.yazi[name]
                lines.extend(yazi_row(mode, key, row['run'], row.get('desc', '')))
            for name in moved:
                _, mode, key = name.split(':', 2)
                if (mode, key) not in occupied:
                    lines.extend(yazi_row(mode, key, 'noop', ''))
            files[YAZI] = (BEGIN + '\n'.join(lines) + '\n' + END if lines else '') + self.base
        if 'zsh' in apps:
            remove = []
            add = []
            for name, key in settings.items():
                if not name.startswith('zsh:'):
                    continue
                _, mode, old = name.split(':', 2)
                if mode == 'menu':
                    continue
                widget = self.actions[name][1].split(' · ')[-1]
                remove.append(shlex.join(['bindkey', '-M', mode, '-r', '--', old]))
                if key:
                    add.append(shlex.join(['bindkey', '-M', mode, '--', key, widget]))
            files[ZSH] = '\n'.join(remove + add + menu_function(settings)) + '\n'
        for path in files:
            if read(path) != self.sources[path] or path.is_symlink():
                raise ValueError(f'文件已变化或为链接，请检查 {path}')
        return files


def yazi_row(mode, key, run, desc):
    on = key.split(' ') if ' ' in key else key
    return [
        f'[[{mode}.prepend_keymap]]',
        'on = ' + json.dumps(on, ensure_ascii=False),
        'run = ' + json.dumps(run, ensure_ascii=False),
        'desc = ' + json.dumps(desc, ensure_ascii=False),
        '',
    ]


def replace(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, mode='w', delete=False) as out:
        out.write(text)
    try:
        if path.exists():
            os.chmod(out.name, path.stat().st_mode & 0o777)
        os.replace(out.name, path)
    finally:
        Path(out.name).unlink(missing_ok=True)
