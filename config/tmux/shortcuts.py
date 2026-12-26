"""Kael key editor. Only key names are persisted, commands come from tmux."""

import base64
import curses
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import subprocess
import sys
import tempfile

apps = runpy.run_path(str(Path(__file__).with_name('keyapps.py')))
APPS = apps['APPS']

CONFIG = Path(os.getenv('XDG_CONFIG_HOME') or Path.home() / '.config')
FILE = CONFIG / 'kael-terminal/shortcuts.json'
DATA = Path(os.getenv('XDG_DATA_HOME') or Path.home() / '.local/share')
BINARY = DATA / 'kael-terminal/bin/tmux'
TMUX = [os.getenv('KAEL_TMUX_BIN') or (str(BINARY) if BINARY.exists() else 'tmux')]
HINTS = [
    '%',
    '"',
    'Up Down Left Right',
    'z',
    'F',
    'c',
    'n',
    'p',
    ',',
    'w',
    'O',
    'd',
    '$',
    '[',
    ']',
    'Space',
    '?',
]
ROOT = dict(
    zip(
        'C-w C-s C-a C-d C-q M-w M-s M-a M-d'.split(),
        '向上分屏 向下分屏 向左分屏 向右分屏 关闭窗格 焦点向上 焦点向下 焦点向左 焦点向右'.split(),
    )
)
PREFIX = dict(
    zip(
        [
            'Space',
            '%',
            '"',
            'z',
            'F',
            'x',
            'M-Space',
            'c',
            'n',
            'p',
            ',',
            'w',
            'O',
            'd',
            '$',
            '[',
            ']',
            '?',
            'Up',
            'Down',
            'Left',
            'Right',
            'C-b',
        ],
        '命令面板 左右分屏 上下分屏 缩放/还原 浮动/平铺 确认关闭窗格 轮换布局 新建窗口 下一窗口 上一窗口 重命名窗口 窗口列表 SessionX 暂离会话 重命名会话 复制模式 粘贴 全部快捷键 焦点向上 焦点向下 焦点向左 焦点向右 发送前缀'.split(),
    )
)
PREFIX['A'] = 'Codex 项目与会话'
CODEX = {
    'Enter': '打开项目或会话', 'n': '新建会话', '/': '搜索会话', 'Tab': '切换会话视图',
    'x': '删除项目或会话', 'T': '回收站',
    'p': '置顶或取消', 'r': '本地改名', 'a': '归档或还原', 'q': '关闭会话面板',
    'Left': '选择项目', 'Right': '选择会话', 'Up': '上一项', 'Down': '下一项',
    'h': '选择项目', 'l': '选择会话', 'k': '上一项', 'j': '下一项',
    'PPage': '上一页', 'NPage': '下一页',
    's': '全文搜索', 'f': '分叉会话', 'v': '收藏项目或会话', 'd': '展开或收起详情',
    'i': '通知中心', 'u': '全部标为已读', 'm': '通知静音或恢复', 'g': '按日期分组',
    'b': '紧凑或舒展列表', 'z': '专注阅读', 'c': '折叠或展开项目分组',
    'o': '项目排序', 'Space': '折叠项目栏', 'H': '通知历史', 'F9': '操作菜单', 'R': '单条通知已读',
}
KAEL = {
    'F2': '快捷键设置',
    '/': '搜索',
    'q': '退出',
    'p': '打印示例',
    'h': '本机帮助',
    't': '选择子命令',
    'j': '向下',
    'k': '向上',
    'n': '下一匹配',
    'N': '上一匹配',
    '[': '上一示例',
    ']': '下一示例',
    'Space': '展开 / 折叠',
    'Tab': '下一分类',
    'BTab': '上一分类',
    'Enter': '查看 / 返回',
    'Left': '折叠 / 上一级',
    'Right': '展开 / 下一级',
    'Up': '上移',
    'Down': '下移',
    'Home': '首项',
    'End': '末项',
    'PPage': '上一页',
    'NPage': '下一页',
    'C-u': '清空',
}
PANEL = {
    'M-1': '筛选工具',
    'M-2': '筛选监控',
    'M-3': '筛选窗格',
    'M-0': '显示全部',
    'C-u': '清空搜索',
    'Tab': '下一项',
    'BTab': '上一项',
    'Enter': '执行',
    'Escape': '关闭',
}
MONITOR = {k: KAEL[k] for k in ('q', 'j', 'k', 'Up', 'Down', 'PPage', 'NPage', 'Home', 'End')}
MONITOR.update({'Tab': '展开核心', 's': '切换排序', 'Left': '上一显卡', 'Right': '下一显卡'})
GROUPS = {
    **APPS,
    'panel': '命令面板',
    'monitor': '资源监控',
    'codex': 'Codex 会话',
    'leader': '前缀',
    'root': '直达',
    'prefix': '前缀键表',
    'kael': 'Kael',
}
KNOWN = {
    'leader': {'C-b': 'tmux 前缀'},
    'root': ROOT,
    'prefix': PREFIX,
    'kael': KAEL,
    'panel': PANEL,
    'monitor': MONITOR,
    'codex': CODEX,
}
SPECIAL = {
    'Up': curses.KEY_UP,
    'Down': curses.KEY_DOWN,
    'Right': curses.KEY_RIGHT,
    'Left': curses.KEY_LEFT,
    'Home': curses.KEY_HOME,
    'End': curses.KEY_END,
    'PPage': curses.KEY_PPAGE,
    'NPage': curses.KEY_NPAGE,
    'BTab': curses.KEY_BTAB,
    'Tab': '\t',
    'Space': ' ',
    'Enter': '\n',
    **{f'F{i}': curses.KEY_F0 + i for i in range(1, 13)},
}


def label(key):
    if not key:
        return '未绑定'
    if key.startswith(('C-', 'M-', 'S-')):
        return {'C': 'Ctrl+', 'M': 'Alt+', 'S': 'Shift+'}[key[0]] + (
            key[2:].upper() if len(key) == 3 and key[0] == 'C' else label(key[2:])
        )
    return {
        'Up': '↑',
        'Down': '↓',
        'Left': '←',
        'Right': '→',
        'BTab': 'Shift+Tab',
        'PPage': 'PgUp',
        'NPage': 'PgDn',
    }.get(key, key)


def valid_key(key):
    return key in SPECIAL or bool(
        re.fullmatch(
            r'[!-~]|C-[a-z]|M-[a-zA-Z0-9]|(?:C-|M-|S-)?(?:Space|Up|Down|Left|Right|F(?:[1-9]|1[0-2]))|', key
        )
    )


def load():
    try:
        data = json.loads(FILE.read_text())
    except FileNotFoundError:
        return {}
    if not isinstance(data, dict):
        raise ValueError('快捷键格式错误')
    for name, key in data.items():
        if name.split(':')[0] in APPS:
            if (
                name.count(':') < 2
                or not isinstance(key, str)
                or not name.isprintable()
                or not key.isprintable()
            ):
                raise ValueError('应用快捷键格式错误')
            continue
        if not re.fullmatch(r'[\w-]+:[!-~]+', name) or not isinstance(key, str) or not valid_key(key):
            raise ValueError('快捷键格式错误')
    return data


def kael_key(key, settings, table='kael'):
    if key in ('\r', curses.KEY_ENTER):
        key = '\n'

    def code(k):
        return chr(ord(k[2]) - 96) if k.startswith('C-') else SPECIAL.get(k, k)

    for default in KNOWN[table]:
        if key == code(settings.get(table + ':' + default, default)):
            return code(default)
    return None if any(key == code(k) for k in KNOWN[table]) else key


def tmux(*args, stdin=None):
    result = subprocess.run([*TMUX, *args], input=stdin, text=True, capture_output=True)
    if result.returncode:
        raise ValueError(result.stderr.strip() or '无法连接 tmux')
    return result.stdout.rstrip()


def bindings(text):
    result = {}
    for line in text.splitlines():
        match = re.fullmatch(r'bind-key\s+(-r\s+)?-T\s+([\w-]+)\s+(\S+)\s+(.+)', line)
        if not match:
            continue
        repeat, table, key, cmd = match.groups()
        if re.search('Mouse|Wheel|Drag|DoubleClick|TripleClick', key):
            continue
        key = key.removeprefix('\\')
        result[table + ':' + key] = [bool(repeat), cmd]
    return result


def snapshot():
    current = bindings(tmux('list-keys'))
    # Keep the original definitions only for touched keys, local to this server.
    saved = tmux('show-options', '-gqv', '@kael-key-backup')
    backup = json.loads(base64.b64decode(saved)) if saved else {}
    for name, value in backup.items():
        if value is None:
            current.pop(name, None)
        else:
            current[name] = value
    return current, backup


# Directional focus already has dedicated Alt bindings in ROOT.
DIRECT_FOCUS = {'prefix:Up', 'prefix:Down', 'prefix:Left', 'prefix:Right'}


def direct_slots(actions):
    # A slot references the original prefix command, even after a remap.
    return {
        'root:' + name: action
        for name, action in actions.items()
        if name.startswith('prefix:') and name not in DIRECT_FOCUS
    }


def parts(name):
    table, default = name.split(':', 1)
    if name.startswith('root:prefix:'):
        return 'root', ''
    if table in APPS:
        default = apps['original_key'](name)
    return table, default


def validate(settings, names):
    used = {}
    direct_keys = {settings.get('root:' + k, k) for k in ROOT}
    direct_keys.add(settings.get('leader:C-b', 'C-b'))
    direct_keys.update(key for n, key in settings.items() if n.startswith('root:prefix:'))
    for name in names:
        table, key = parts(name)
        key = settings.get(name, key)
        if table in APPS:
            if name in settings and key:
                apps['validate'](table, key)
                if name.startswith('zsh:menu:'):
                    apps['menu_code'](key)
            scope = table if table == 'tabby' else table + ':' + name.split(':')[1]
            for combo in (key.split('|') if table == 'tabby' else [key]):
                combo = combo.strip().casefold() if table == 'tabby' else combo
                if not combo:
                    continue
                other = used.get((scope, combo))
                if other and (name in settings or other in settings):
                    raise ValueError(f'{combo} 已用于 {other}')
                used[scope, combo] = name
            continue
        if name in settings and not valid_key(key):
            raise ValueError('请使用 C-g、M-a、F3、Left 或单字符等键名')
        if table in ('kael', 'monitor', 'codex', 'panel') and name in settings and len(key) > 3 and key not in SPECIAL:
            raise ValueError('此分组请使用可录制的按键')
        if not key:
            if table == 'leader' or name in ('panel:Escape', 'panel:Enter'):
                raise ValueError('此操作必须保留按键')
            continue
        if table in ('leader', 'root'):
            table = 'root'
            if name in settings and (len(key) == 1 or key in ('Space', 'Enter', 'Tab')):
                raise ValueError('直达键请使用 Ctrl、Alt 或功能键')
        if table == 'panel' and (
            key == 'M-Space' or len(key) == 1 or key == 'Space' or re.fullmatch('M-[A-Z]', key)
        ):
            raise ValueError('搜索面板请使用组合键或功能键')
        if table in ('kael', 'monitor', 'codex') and (key.startswith('M-') or key in ('C-c', 'C-z', 'C-s', 'C-q')):
            raise ValueError('Kael 请使用单键或功能键')
        if table == 'codex' and key in ('C-i', 'C-j', 'C-m'):
            raise ValueError('请直接使用 Tab 或 Enter')
        if table == 'kael' and name in settings and key in direct_keys:
            raise ValueError('此键会被 tmux 拦截，请先修改直达键或前缀')
        if (table, key) in used:
            other = used[table, key]
            raise ValueError(f'{label(key)} 已用于 {title(other)}')
        used[table, key] = name


def title(name, actions=None):
    table, default = name.split(':', 1)
    if name.startswith('root:prefix:'):
        return PREFIX.get(default.removeprefix('prefix:')) or (actions or {}).get(name, [0, default])[1]
    return KNOWN.get(table, {}).get(default) or (actions or {}).get(name, [0, name])[1]


def apply(settings):
    actions, old = snapshot()
    slots = direct_slots(actions)
    if (
        not old
        and not any(n in actions or n in slots or n == 'leader:C-b' for n in settings)
        and not tmux('show-options', '-gqv', '@kael-key-backup')
    ):
        return
    validate(settings, [*actions, *slots, 'leader:C-b'])
    # Only physical keys belong in the server backup. Remove all old
    # bindings before assigning destinations so swaps work in either order.
    backup = {name: actions[name] for name in settings if name in actions}
    targets = {name: action for name, action in actions.items() if name not in backup}
    for name, key in settings.items():
        if key and (name in actions or name in slots):
            dest = name.split(':')[0] + ':' + key
            backup[dest] = actions.get(dest)
            targets[dest] = slots[name] if name in slots else actions[name]
    lines = []
    for name in sorted(old.keys() | backup.keys()):
        table, key = name.split(':', 1)
        dest = f'-T {table} {shlex.quote(key)}'
        if name in targets:
            repeat, cmd = targets[name]
            lines.append('bind-key ' + ('-r ' if repeat else '') + dest + ' ' + cmd)
        else:
            lines.append('unbind-key -q ' + dest)
    prefix = settings.get('leader:C-b', 'C-b')
    lines.append('set -g prefix ' + shlex.quote(prefix))
    # Each hint uses a separate format variable, so key names stay literal.
    for index, default in enumerate(HINTS):
        value = ''.join(label(settings.get('prefix:' + key, key)) for key in default.split())
        lines.append(f'set -g @kael-cap-{index} ' + shlex.quote(value))
    encoded = base64.b64encode(json.dumps(backup).encode()).decode()
    lines.append('set -g @kael-key-backup ' + encoded)
    source = '\n'.join(lines) + '\n'
    tmux('source-file', '-n', '-', stdin=source)
    tmux('source-file', '-', stdin=source)


def save(settings, original, live, applications):
    FILE.parent.mkdir(parents=True, exist_ok=True)
    if load() != original:
        raise ValueError('配置已被其他窗口修改，请重新打开')
    files = applications.render(settings, original)
    touched = []
    tmux_changed = any(
        n.split(':')[0] not in (*APPS, 'panel', 'kael', 'monitor', 'codex') and settings.get(n) != original.get(n)
        for n in settings.keys() | original.keys()
    )
    applied = False
    try:
        for path, text in files.items():
            if path.exists():
                backup = path.with_name(path.name + '.before-kael-keys')
                if not backup.exists():
                    apps['replace'](backup, applications.sources[path])
            apps['replace'](path, text)
            touched.append(path)
        if live and tmux_changed:
            apply(settings)
            applied = True
        apps['replace'](FILE, json.dumps(settings, ensure_ascii=False, indent=2) + '\n')
    except (OSError, ValueError):
        for path in touched:
            apps['replace'](path, applications.sources[path])
        if applied:
            apply(original)
        raise
    applications.sources.update(files)


def inventory(live):
    actions = {
        table + ':' + key: [False, name] for table, items in KNOWN.items() for key, name in items.items()
    }
    if live:
        actions.update(snapshot()[0])
    else:
        # Read the binary's actual built-ins without starting a session or shell.
        with tempfile.TemporaryDirectory() as folder:
            args = ['-S', folder + '/socket', '-f', '/dev/null', 'start-server', ';', 'list-keys']
            try:
                actions.update(bindings(tmux(*args)))
            except (OSError, ValueError):
                pass
    actions.update(direct_slots(actions))
    return actions


def record(win, key):
    if key == '\x1b':
        win.timeout(160)
        try:
            char = win.get_wch()
        except curses.error:
            return None
        finally:
            win.timeout(-1)
        if char == ' ':
            return 'M-Space'
        if isinstance(char, str) and re.fullmatch('[a-zA-Z0-9]', char):
            return 'M-' + char
    if key == '\r' or key == curses.KEY_ENTER:
        return 'Enter'
    for name, value in SPECIAL.items():
        if value == key:
            return name
    if isinstance(key, str):
        if 1 <= ord(key) <= 26:
            return 'C-' + chr(96 + ord(key))
        if re.fullmatch('[!-~]', key):
            return key
    raise ValueError('请按一个字母、符号、功能键或组合键')


def key_header(ui, put, h, w, live, dirty, count, elapsed):
    status = '● 未保存' if dirty else f'自定义 {count}'
    tone = ui.GOLD if dirty else ui.ACCENT
    if h < 16 or w < 48:
        put(0, 1, 'KAEL', ui.ACCENT)
        put(0, 7, '╱  快捷键', ui.INK)
        put(0, w - 14, status, tone)
        return 1

    divider = ui.draw_logo(put, elapsed)
    put(1, divider + 4, '快捷键设置', ui.INK)
    put(2, divider + 4, 'KEY BINDINGS', ui.SOFT)
    if w >= 62:
        put(1, w - 15, status, tone)
        put(2, w - 15, 'tmux · 在线' if live else 'tmux · 离线', ui.SOFT)
    else:
        put(0, w - 14, status, tone)
    return len(ui.LOGO) + 2


def load_ui():
    # Use the same renderer in the repository and in deployed tmux popups.
    source_bin = Path(__file__).resolve().parents[2] / 'bin'
    installed_bin = DATA / 'kael-terminal/bin'
    folder = source_bin if (source_bin / 'kael_ui.py').is_file() else installed_bin
    sys.path.insert(0, str(folder))
    try:
        import kael_ui as ui
        return ui
    finally:
        sys.path.pop(0)


def editor(win, live):
    ui = load_ui()
    original = load()
    draft = original.copy()
    actions = inventory(live)
    applications = apps['Applications'](draft)
    actions.update(applications.actions)
    tabs = ['全部', *dict.fromkeys([*KNOWN, *APPS, *(n.split(':')[0] for n in actions)]), '已修改']
    quick = {
        '1': '全部', '2': 'prefix', 'D': 'root', '3': 'kael', '4': 'panel', '5': 'monitor', 'X': 'codex',
        '6': 'tabby', '7': 'zsh', '8': 'nvim', '9': 'yazi', '0': '已修改',
    }
    short_labels = {'prefix': '前缀', 'panel': '面板', 'monitor': '监控', 'codex': 'Codex', '已修改': '改键', 'nvim': 'Nvim'}
    curses.raw()
    curses.set_escdelay(40)
    try:
        curses.curs_set(0)
    except curses.error:
        pass
    display = ui.Display(win)
    styles = (0, ui.ACCENT, ui.SOFT, ui.ACTIVE, ui.GOLD)

    def put(y, x, text, style=0, limit=None):
        # App descriptions can contain control characters. Keep them out of ANSI output.
        if not text.isprintable():
            text = ''.join(c if c.isprintable() else ' ' for c in text)
        display.put(y, x, text, styles[style], limit)

    def current(name):
        return draft.get(name, parts(name)[1])

    index = tab = 0
    query = mode = typed = ''
    message = ' · '.join(applications.warnings)
    while True:
        h, w = display.begin()
        if h < 11 or w < 36:
            put(0, 0, '请放大到 36 × 11   q 退出', 4)
            if display.read() == 'q' and draft == original:
                return
            continue
        group = tabs[tab]
        matches = [
            n
            for n in actions
            if (not tab or n.split(':')[0] == group or (group == '已修改' and n in draft))
            and all(
                word in ' '.join(
                    (n, GROUPS.get(n.split(':')[0], ''), title(n, actions), label(current(n)), actions[n][1])
                ).casefold()
                for word in query.casefold().split()
            )
        ]
        index = max(0, min(index, len(matches) - 1))
        name = matches[index] if matches else None
        header = display.header(lambda elapsed: key_header(
            ui, display.put, h, w, live, original != draft, len(draft), elapsed))
        search_row = header + int(w >= 82)
        first = search_row + 2
        rows = h - first - 5
        top = max(0, min(index - rows // 2, len(matches) - rows))
        if w >= 82:
            for i, (shortcut, scope) in enumerate(quick.items()):
                caption = short_labels.get(scope, GROUPS.get(scope, scope))
                put(
                    header,
                    1 + i * (w - 2) // len(quick),
                    f'{shortcut} {caption}',
                    1 if group == scope else 2,
                    min(7, (w - 2) // len(quick)),
                )
        put(search_row, 1, f' ‹ {GROUPS.get(group,group)} › ', 3, 16)
        put(
            search_row,
            18,
            ('D 直达  ' if w < 82 and not query and mode != 'search' else '')
            + '/ '
            + (query or ('' if mode == 'search' else '搜索操作或按键'))
            + ('▏' if mode == 'search' else ''),
            1 if query else 2,
            max(7, w - 31),
        )
        put(search_row, w - 11, f'{index+1 if name else 0}/{len(matches)}', 2)
        wide = w >= 68
        pos = w - (30 if wide else 15)
        put(first - 1, 2, '范围          操作' if wide else '操作', 2)
        put(first - 1, pos, '当前按键', 2)
        if wide:
            put(first - 1, w - 15, '默认按键', 2)
        for y, item in enumerate(matches[top : top + rows], first):
            table, default = parts(item)
            sel = item == name
            if sel:
                put(y, 1, ' ' * (w - 2), 3)
            if len(matches) > rows:
                put(
                    y,
                    w - 2,
                    '┃' if y == first + round(index * (rows - 1) / (len(matches) - 1)) else '│',
                    1 if sel else 2,
                )
            put(y, 1, ' ▸' if sel else ' •' if item in draft else '', 3 if sel else 1)
            if wide:
                put(y, 4, GROUPS.get(table, table), 3 if sel else 2, 11)
            x = 16 if wide else 4
            put(y, x, title(item, actions), 3 if sel else 0, pos - x - 1)
            put(y, pos, label(current(item)), 3 if sel else 1, 14)
            if wide:
                put(y, w - 15, label(default), 3 if sel else 2)
        if not name:
            unavailable = next(
                (msg for msg in applications.warnings if msg.startswith(APPS.get(group, '---'))), None
            )
            put(
                first,
                3,
                unavailable
                or ('未发现应用配置' if not query and group in APPS else '没有匹配项   / 修改搜索'),
                2,
            )
        put(h - 5, 1, '─' * (w - 2), 2)
        if name:
            table, default = parts(name)
            put(h - 4, 2, f'{table}  ·  {label(default)}  →  {label(current(name))}    {actions[name][1]}', 1)
        prompt = {
            'record': '按下新快捷键   Esc 取消',
            'quit': '放弃未保存的修改？  y 确认 · 其他键返回',
            'reset': '恢复全部默认值？  y 确认 · 其他键返回',
            'search': '输入关键词   Enter 完成   Esc 清空',
        }
        if name:
            prompt['type'] = typed + '▏  ' + apps['EXAMPLES'].get(table, '例如 C-g、M-a、F3 或单键')
        hint = '保存后立即应用到当前 tmux' if live else 'tmux 设置在新服务启动时生效'
        if name and table in APPS:
            hint = f'重新打开 {APPS[table]} 后生效 · e 输入 ' + apps['EXAMPLES'][table]
        elif name and table == 'root':
            hint = (
                '直达键优先于 Shell 和编辑器。关闭窗格可能丢失未保存的内容。'
                if default == 'C-q'
                else '直达键无需前缀，会优先于 Shell 和编辑器接收按键'
            )
        put(h - 3, 2, prompt.get(mode, message or hint), 4 if mode or message else 2)
        put(
            h - 2,
            2,
            '↑↓ 选择  Tab 分组  / 搜索  ↵ 录制  e 手输' if wide else 'Tab 分组  / 搜索  ↵ 录制  e 手输',
        )
        put(
            h - 1,
            2,
            (
                'd 解绑   r 恢复   R 全部恢复   s 保存   q 退出'
                if wide
                else 'd 解绑 r 恢复 R 全部 s 保存 q 退出'
            ),
            1,
        )
        key = display.read_animated()
        if key == curses.KEY_RESIZE:
            continue
        message = ''
        try:
            if mode == 'search':
                if key in ('\n', '\r', curses.KEY_ENTER, '\x1b'):
                    mode = ''
                if key in ('\x1b', '\x15'):
                    query = ''
                elif key in (curses.KEY_BACKSPACE, '\x7f', '\b'):
                    query = query[:-1]
                elif isinstance(key, str) and key.isprintable():
                    query += key
                index = 0
            elif mode in ('quit', 'reset'):
                if key == 'y':
                    if mode == 'quit':
                        return
                    draft.clear()
                mode = ''
            elif mode == 'type' and key not in ('\n', '\r', curses.KEY_ENTER):
                if key == '\x1b':
                    mode = ''
                elif key in (curses.KEY_BACKSPACE, '\x7f', '\b'):
                    typed = typed[:-1]
                elif key == '\x15':
                    typed = ''
                elif isinstance(key, str) and key.isprintable():
                    typed += key
            elif mode in ('record', 'type') or (name and key in ('d', 'r')):
                value = (
                    typed if mode == 'type' else record(win, key) if mode else default if key == 'r' else ''
                )
                if mode == 'record' and value and table in APPS:
                    value = apps['native'](table, value)
                mode = ''
                if value is None:
                    continue
                updated = draft.copy()
                if value == default:
                    updated.pop(name, None)
                else:
                    updated[name] = value
                validate(updated, [name2 for name2 in actions if name2 != name] + [name])
                draft = updated
                message = '已修改   s 保存生效'
            elif key in ('q', '\x1b'):
                if draft == original:
                    return
                mode = 'quit'
            elif key == 'R':
                mode = 'reset'
            elif key == 's':
                changed_apps = {
                    n.split(':')[0] for n in draft.keys() | original.keys() if draft.get(n) != original.get(n)
                } & APPS.keys()
                save(draft, original, live, applications)
                original = draft.copy()
                message = '已保存并同步到 Kael' + (' 和当前 tmux' if live else '')
                if changed_apps:
                    message = '已同步 Kael · 请重启 ' + ' / '.join(APPS[a] for a in sorted(changed_apps))
            elif key == 'e' and name:
                typed = ''
                mode = 'type'
            elif key in quick:
                tab = tabs.index(quick[key])
                index = 0
                query = ''
            elif key in ('\t', curses.KEY_BTAB):
                tab = (tab + (1 if key == '\t' else -1)) % len(tabs)
                index = 0
            elif key == '/':
                mode = 'search'
            elif key in ('\n', '\r', curses.KEY_ENTER) and name:
                mode = 'record'
            else:
                index += {
                    curses.KEY_UP: -1,
                    curses.KEY_DOWN: 1,
                    'j': 1,
                    'k': -1,
                    curses.KEY_NPAGE: rows,
                    curses.KEY_PPAGE: -rows,
                    curses.KEY_HOME: -len(actions),
                    curses.KEY_END: len(actions),
                }.get(key, 0)
        except (ValueError, OSError) as error:
            mode = ''
            message = str(error)


def main():
    if sys.argv[1:2] == ['--apply']:
        TMUX.extend(['-S', sys.argv[2]])
        apply(load())
    elif os.getenv('TMUX') and '--popup' not in sys.argv:
        tmux(
            'display-popup',
            '-E',
            '-w',
            '90%',
            '-h',
            '90%',
            '-b',
            'rounded',
            '-S',
            'fg=#b1e969',
            sys.executable,
            __file__,
            '--popup',
        )
    else:
        curses.wrapper(editor, bool(os.getenv('TMUX')))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, curses.error) as error:
        sys.exit(f'Kael 快捷键 · {error}')
