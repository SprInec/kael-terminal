"""Show a searchable action list, then dispatch after the modal pane closes."""
import os
import runpy
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unicodedata

keys = runpy.run_path(str(Path(__file__).with_name('shortcuts.py')))
try:
    settings = keys['load']()
except (ValueError, OSError):
    settings = {}


def mapped(key):
    return settings.get('prefix:' + key, key)


# Labels, search terms and actions are separate. Never run the search text.
BINDINGS = [
    ('窗口', '新建窗口', 'new terminal window', 'c'),
    ('窗格', '左右分屏', 'split horizontal right', '%'),
    ('窗格', '上下分屏', 'split vertical down', '"'),
    ('窗格', '缩放 / 还原', 'zoom', 'z'),
    ('窗格', '浮动 / 平铺', 'float tile', 'F'),
    ('窗格', '轮换布局', 'next layout', 'M-Space'),
    ('会话', '切换会话 SessionX', 'switch session', 'O'),
    ('会话', 'Codex 项目与会话', 'codex sessions history', 'A'),
    ('窗口', '窗口列表', 'choose window', 'w'),
    ('窗口', '重命名窗口', 'rename window', ','),
    ('窗口', '上一窗口', 'previous window', 'p'),
    ('窗口', '下一窗口', 'next window', 'n'),
    ('会话', '重命名会话', 'rename session', '$'),
    ('会话', '暂离会话', 'detach session', 'd'),
    ('编辑', '复制模式', 'copy mode', '['),
    ('编辑', '粘贴缓冲区', 'paste buffer', ']'),
    ('帮助', '全部快捷键', 'help keys shortcuts', '?'),
]
TOOLS = [
    ('文件', 'Yazi 文件管理', 'files', 'yazi'),
    ('开发', 'Neovim 编辑器', 'nvim editor', 'nvim'),
    ('开发', 'Gitoui 提交历史', 'git history', 'gitoui'),
    ('开发', 'Codex 助手', 'ai', 'codex'),
    ('远程', 'SSHub 远程连接', 'ssh sftp', 'sshub'),
    ('系统', 'btop 资源监控', 'monitor system', 'btop'),
    ('任务', 'Tudo 待办与笔记', 'todo notes', 'tudo'),
    ('监控', 'CPU 核心状态', 'cores temperature', 'cpu'),
    ('监控', 'GPU 训练监控', 'vram training', 'gpu'),
    ('设置', '快捷键设置', 'shortcuts keymap', 'keys'),
    ('帮助', 'Kael 命令手册', 'kael commands help', 'kael'),
]


# Keep explanations out of the searchable text. Each entry describes the
# actual action, including where a tool opens and what happens to this shell.
HELP = {
    'c': '新建一个终端窗口，当前窗口继续运行',
    '%': '在右侧打开一个新窗格',
    '"': '在下方打开一个新窗格',
    'z': '放大当前窗格，再次执行即可恢复',
    'F': '在居中浮窗和原平铺布局之间切换',
    'M-Space': '依次切换 tmux 的预设布局',
    'O': '打开 SessionX，搜索、预览或创建会话',
    'A': '跳转在线窗格，搜索或恢复历史对话',
    'w': '在窗口树中选择窗口或窗格',
    ',': '输入当前窗口的新名称',
    'p': '切换到上一个窗口',
    'n': '切换到下一个窗口',
    '$': '输入当前会话的新名称',
    'd': '断开当前客户端，会话和进程继续运行',
    '[': '浏览历史输出并选择文字',
    ']': '把最近的 tmux 缓冲区粘贴到当前程序',
    '?': '查看当前 tmux 实际绑定的快捷键',
    'cpu': '查看逐核负载、内存、温度与进程',
    'gpu': '查看显存、温度、功耗和计算进程，可切换显卡',
    'yazi': '浏览当前目录，预览和管理文件',
    'nvim': '在当前目录启动 Neovim',
    'gitoui': '浏览当前仓库的提交、分支和变更',
    'codex': '从当前目录启动 Codex 对话',
    'sshub': '选择 SSH 主机，连接终端或传输文件',
    'btop': '查看系统负载、磁盘和网络活动',
    'tudo': '浏览待办列表和 Markdown 笔记',
    'keys': '配置 tmux、Kael、Tabby、Zsh、Neovim 和 Yazi 快捷键',
    'kael': '按分类浏览命令、参数、快捷键和使用示例',
}


# Same default grass green as tmux's @pane-focus-colour.
ACCENT = '#b1e969'
ACCENT_RGB = ';'.join(map(str, bytes.fromhex(ACCENT[1:])))


def colour(text, rgb):
    # Reset foreground only so fzf keeps the selected row's highlight.
    return f'\033[38;2;{rgb}m{text}\033[39m'


def pad(text, size):
    used = sum(2 if unicodedata.east_asian_width(ch) in 'WF' else 1 for ch in text)
    return text + ' ' * max(1, size - used)


def entries(width):
    actions = BINDINGS + TOOLS
    # The index is only an opaque return value, independent of ranking.
    priority = ('c', 'O', 'cpu', 'gpu', 'yazi', 'nvim', 'gitoui', 'codex', 'sshub', 'btop', 'tudo')
    def rank(item):
        key = item[1][-1]
        return priority.index(key) if key in priority else len(priority)

    for index, (group, title, terms, action) in sorted(enumerate(actions), key=rank):
        tool = index >= len(BINDINGS)
        hint = keys['label'](mapped(action))
        detail = HELP[action]
        tone = ACCENT_RGB
        if group == '监控':
            hint = '浮窗'
        elif action == 'keys':
            hint = '配置'
        elif tool:
            group, hint = '工具', '新窗口'
            detail = '当前目录 · 新窗口   ' + detail
            if not shutil.which(action):
                hint, tone, detail = '未安装', '245;168;120', f'未找到 {action}，请先检查安装与 PATH'
        else:
            detail = f'Prefix  {hint}   ·   {detail}'
        tag = colour(f' {group} ', tone)
        if width >= 72:
            label = (f'{tag}  {pad(title, 23)}' + colour(pad(terms, width - 50), '145;160;131')
                     + colour(f' {hint} ', tone))
        else:
            label = f'{tag} {title}  ' + colour(terms, '145;160;131')
        yield f'{index}\t{label}\t{detail}'


def panel(key):
    return settings.get('panel:'+key,key)


def panel_bindings():
    commands = ['change-query(^工具)', 'change-query(^监控)', 'change-query(^窗格)',
                'clear-query', 'clear-query', 'down', 'up', 'accept', 'abort']
    def fzf_key(name):
        return {'BTab':'shift-tab','Escape':'esc','PPage':'pgup','NPage':'pgdn'}.get(
            name, name.replace('C-', 'ctrl-').replace('M-', 'alt-').lower())
    mapped_keys = {fzf_key(panel(k)):cmd for k,cmd in zip(keys['PANEL'],commands) if panel(k)}
    for k in keys['PANEL']:
        mapped_keys.setdefault(fzf_key(k),'ignore')
    return ','.join(f'{k}:{v}' for k,v in mapped_keys.items())


def pick(output):
    width, height = shutil.get_terminal_size()
    wide = width >= 66
    title = 'Kael Command Palette' if width >= 30 else 'Kael'
    args = ['fzf', '--sync', '--cycle', '--no-hscroll', '--ansi', '--delimiter=\t',
            '--with-nth=2', '--accept-nth=1', '--layout=reverse', '--border=rounded',
            f'--border-label= ◈  {title} ', '--border-label-pos=3', '--no-multi',
            '--prompt=  ⌕  ', '--pointer=▸', '--gutter= ', '--highlight-line', '--info=inline-right',
            '--ghost=搜索命令或工具…' if wide else '--ghost=搜索…',
            '--bind='+panel_bindings(),
            f'--color=bg:-1,bg+:#34462a,fg:#dce5d3,fg+:#f4ffe9,hl:{ACCENT},hl+:{ACCENT},'
            f'border:{ACCENT},label:{ACCENT},prompt:{ACCENT},pointer:{ACCENT},header:#bdcdb0,'
            f'info:{ACCENT},separator:#48533e,footer:#b0c1a0,ghost:#819475,'
            'preview-bg:-1,preview-fg:#dcefc9,scrollbar:#789556']
    # fzf's visible counter is matches/all. Only the cursor position and
    # filtered size describe selection. No query or item enters this command.
    report = r"""printf '\033]777;kael-nav;palette;%d/%d\007' "$FZF_POS" "$FZF_MATCH_COUNT" > /dev/tty"""
    args += ['--bind=' + ','.join(f'{event}:execute-silent({report})'
                                  for event in ('focus', 'result', 'zero'))]
    if height >= 9:
        footer = '↑↓ / Tab 选择    Enter 执行    Ctrl+U 清空    Esc 关闭' if wide else 'Enter 执行  Esc 关闭'
        if settings:
            footer = '   '.join(keys['label'](panel(k))+' '+text for k,text in
                               [('Tab','下移'),('BTab','上移'),('Enter','执行'),('C-u','清空'),('Escape','关闭')]
                               if panel(k))
        args += ['--footer=' + footer, '--footer-border=top']
    if height >= 12 and width >= 44:
        # A fixed printf command. fzf shell-quotes field 3 and never executes the query.
        args += ["--preview=printf '  %s' {3}", '--preview-window=down,1,border-none,noinfo']
    if wide and height >= 15:
        tabs = [('1', '工具'), ('2', '监控'), ('3', '窗格'), ('0', '全部')]
        args += ['--header=' + '   '.join(colour(' ' + keys['label'](panel('M-'+key)) + ' ', ACCENT_RGB)
                                          + ' ' + label for key, label in tabs)]
    env = dict(os.environ, FZF_DEFAULT_OPTS='', FZF_DEFAULT_OPTS_FILE='', SHELL='/bin/sh')
    result = subprocess.run(args, input='\n'.join(entries(width)), stdout=subprocess.PIPE, text=True, env=env)
    if result.returncode == 0:
        Path(output).write_text(result.stdout.strip())


def show(client, pane, width, height):
    data = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
    installed = data / 'kael-terminal/bin/tmux'
    binary = os.environ.get('KAEL_TMUX_BIN') or (installed if installed.is_file() else 'tmux')

    def tmux(*args):
        return subprocess.check_output([binary, *args], text=True).removesuffix('\n')

    def notify(message):
        tmux('display-message', '-c', client, message)

    if not shutil.which('fzf'):
        return notify('Kael Command Palette 需要 fzf')
    w, h = min(80, int(width) - 2), min(20, int(height) - 2)
    if w < 24 or h < 6:
        return notify('命令面板需要至少 26 列和 8 行工作区')
    with tempfile.TemporaryDirectory(prefix='kael-palette-') as folder:
        output = Path(folder) / 'choice'
        tmux('display-popup', '-BE', '-c', client, '-t', pane, '-x', str(int(width) - w - 1),
             '-y', str(int(height) - 1), '-w', str(w), '-h', str(h),
             sys.executable, __file__, '--pick', str(output))
        if not output.exists():
            return
        choice = output.read_text()
    if not choice.isdecimal() or int(choice) >= len(BINDINGS) + len(TOOLS):
        return
    index = int(choice)
    if tmux('display-message', '-p', '-c', client, '#{pane_id}') != pane:
        return notify('活动窗格已切换，操作已取消')
    if index < len(BINDINGS):
        prefix = tmux('show-options', '-Av', '-t', pane, 'prefix')
        if not prefix or prefix == 'None':
            return notify('当前会话未设置 Prefix')
        key = mapped(BINDINGS[index][3])
        if not key:
            return notify('该操作已解绑，可在快捷键设置中恢复')
        tmux('send-keys', '-K', '-c', client, prefix, key)
    else:
        tool = TOOLS[index - len(BINDINGS)][3]
        if tool == 'keys':
            tmux('display-popup', '-E', '-c', client, '-t', pane, '-w', '90%', '-h', '90%',
                 '-b', 'rounded', '-S', 'fg=#b1e969', sys.executable,
                 str(Path(__file__).with_name('shortcuts.py')), '--popup')
            return
        if tool in ('cpu', 'gpu'):
            tmux('display-popup', '-E', '-c', client, '-t', pane, '-w', '80%', '-h', '75%',
                 '-b', 'rounded', '-S', 'fg=#85e6bd', '-T', f' {tool.upper()} ',
                 '/usr/bin/python3', str(Path(__file__).with_name('monitor.py')), tool)
            return
        if not shutil.which(tool):
            return notify(f'找不到 {tool}，请检查安装和 PATH')
        session = tmux('display-message', '-p', '-t', pane, '#{session_id}')
        directory = tmux('display-message', '-p', '-t', pane, '#{pane_current_path}')
        tmux('new-window', '-t', session + ':', '-c', directory.replace('#', '##'), '-n', tool,
             'zsh', '-ic', tool)


if __name__ == '__main__':
    if sys.argv[1] == '--pick':
        pick(sys.argv[2])
    else:
        show(*sys.argv[1:])
