"""Activate new status controls on existing Kael servers without restarting them."""
import os
from pathlib import Path
import re
import subprocess


SOCKETS = ('kael-borders', 'kael-borders-sixel')
CONTROL = re.compile(r'bind-key -n (MouseDown[13]Control[56]) ')
PREVIEW = re.compile(r'set -g (@kael-(?:memory|disk|load|host|clock)-preview) ')


def missing_controls(config, state):
    """Add only new defaults. Leave runtime overrides and preview opt-outs alone."""
    keys = set(re.findall(r'^bind-key\s+-T\s+root\s+(\S+)', state, re.M))
    names = {line.split()[0] for line in state.splitlines() if line.strip()}
    for line in config.splitlines():
        key = CONTROL.match(line)
        option = PREVIEW.match(line)
        if (key and key[1] not in keys) or (option and option[1] not in names):
            yield line


def missing_features(binary, pane_layout):
    # Different builds share a version string. Check the native preview
    # dispatcher and the OSC layout writer in each executable only once.
    data = binary.read_bytes()
    missing = []
    if b'@kael-memory-preview' not in data:
        missing.append('新增悬停')
    if pane_layout:
        if b'\033]7759;1;' not in data:
            missing.append('Tabby 独立窗格布局')
        elif b'\033]7760;?' not in data or b'\033]7761;1;' not in data:
            missing.append('Tabby 本地边框动画与拖动预览')
    return '、'.join(missing)


def sync_server(binary, socket, config_dir, config, report, pane_layout):
    def run(*args, source=''):
        return subprocess.run([binary, '-N', '-L', socket, *args], text=True, input=source,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              errors='replace', timeout=3, check=True).stdout

    try:
        result = run('display-message', '-p', '#{pid}\t#{HOME}\t#{XDG_CONFIG_HOME}',
                     ';', 'show-options', '-g', ';', 'list-keys', '-T', 'root')
    except subprocess.CalledProcessError as exc:
        if 'no server running' in exc.stderr or 'No such file or directory' in exc.stderr:
            return
        raise
    header, _, state = result.partition('\n')
    pid, home, xdg = header.split('\t')
    if not pid.isdecimal() or Path(xdg or Path(home) / '.config') != config_dir:
        return
    if not re.search(r'^@status-right-job .*tmux/status(?:_client)?\.py', state, re.M):
        return
    commands = list(missing_controls(config, state))
    # Upgrade only exact legacy defaults, leaving customized probes alone.
    for line in config.splitlines():
        if '/tmux/status_client.py"' not in line or not line.startswith('set -g @'):
            continue
        name, value = line.split(maxsplit=3)[2:]
        old = value[1:-1].replace('/usr/bin/python3 -S ', 'python3 ').replace('status_client.py', 'status.py')
        if run('show-options', '-gqv', name).rstrip('\n') == old:
            commands.append(line)
    if commands:
        result = run('source-file', '-', ';', 'show-options', '-g', ';', 'list-keys', '-T', 'root',
                     source='\n'.join(commands) + '\n')
        if any(missing_controls(config, result)):
            report('!', f'{socket} 未完整加载状态栏入口，请检查定制 tmux 版本')
        else:
            report('OK', f'{socket} 已补齐 {len(commands)} 项状态栏绑定与悬停配置')
    try:
        missing = missing_features(Path('/proc') / pid / 'exe', pane_layout)
    except OSError:
        report('!', f'{socket} 无法确认运行版本。若仍在使用旧版 tmux，请在会话结束后重新启动服务。')
    else:
        if missing:
            report('!', f'{socket} 仍在运行旧版 tmux。请等所有会话正常结束后重新启动服务以启用{missing}。仅断开重连无效。')


def activate(binary, config_dir, source, report, *, pane_layout=False):
    folder = config_dir / 'tmux'
    required = ('status.conf', 'status.py', 'status_client.py', 'monitor.py', 'usage.py', 'usage_actions.py')
    conflicts = [name for name in required if not (folder / name).is_file()
                 or (folder / name).read_bytes() != (source / name).read_bytes()]
    if conflicts:
        report('!', '状态栏文件有本地修改或缺失，未热加载。请合并或恢复：' + '、'.join(conflicts))
        return
    if not binary.is_file() or not os.access(binary, os.X_OK):
        report('!', f'未找到定制 tmux：{binary}，请检查 KAEL_TMUX_BIN 或运行 ./bootstrap.sh')
        return
    if missing := missing_features(binary, pane_layout):
        report('!', f'当前 tmux 不支持{missing}，请用 vendor/tmux/build.sh 重建 {binary}')
    config = (source / 'status.conf').read_text()
    config += '\n' + '\n'.join(line for line in (source / 'tmux.conf').read_text().splitlines()
                              if '/tmux/status_client.py"' in line)
    for socket in SOCKETS:
        try:
            sync_server(binary, socket, config_dir, config, report, pane_layout)
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            report('!', f'{socket} 状态栏热加载失败（{type(exc).__name__}），可在该服务内重新加载 status.conf')
