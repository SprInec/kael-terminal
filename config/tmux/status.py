#!/usr/bin/env python3
"""Linux tmux status queries for both one-shot and shared execution."""
import colorsys
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import termios
import time
import unicodedata
from urllib.parse import urlsplit


def safe(text):
    # Shell arguments are quoted by tmux; output must not introduce tmux styles.
    return ''.join(c for c in str(text) if not unicodedata.category(c).startswith('C')).replace('#', '＃')


def width(text):
    return sum(0 if unicodedata.combining(c) else 2 if unicodedata.east_asian_width(c) in ('W', 'F') else 1 for c in text)


def trim(text, limit, tail=False):
    if width(text) <= limit:
        return text
    if limit <= 1:
        return '…'[:max(0, limit)]
    chars = reversed(text) if tail else iter(text)
    result = ''
    used = 0
    for char in chars:
        used += width(char)
        if used > limit - 1:
            break
        result += char
    return '…' + result[::-1] if tail else result + '…'


GIT_COLOURS = {'=': '#ff746c', '−': '#e6a091', '!': '#e4bd76', '+': '#85e6bd',
               '?': '#c2a8ef', '⇡': '#79bfff', '⇣': '#ffab73'}
GIT_NAMES = {'=': '冲突', '−': '删除', '!': '未暂存', '+': '已暂存',
             '?': '未跟踪', '⇡': '领先', '⇣': '落后'}


def paint(text, colour, bold=False):
    return f'#[fg={colour},{"bold" if bold else "nobold"},noreverse]{text}'


def field(target, spans):
    return (''.join(t for t, *_ in spans),
            f'#[range=control|{target}]' + ''.join(paint(*s) for s in spans) +
            '#[range=right]#[default]')


def breadcrumbs(path, root, limit, accent, muted, foreground, divider):
    # Keep the leaf and project name before spending cells on ancestors.
    base = root or (Path.home() if path.is_relative_to(Path.home()) else Path('/'))
    names = [safe('~' if base == Path.home() else base.name or '/')]
    names.extend(safe(part) for part in path.relative_to(base).parts)
    room = limit - 2
    gap = ' › '
    if len(names) > 1 and sum(map(width, names)) + 3 * (len(names) - 1) > room:
        if root and room >= 10:
            gap = ' › … › ' if len(names) > 2 and room >= 7 + width(names[0] + names[-1]) else ' › '
            space = room - width(gap)
            leaf = trim(names[-1], max(space - width(names[0]), (space + 1) // 2))
            names = [trim(names[0], space - width(leaf)), leaf]
        else:
            names = names[-1:]
            if not root and width(names[0]) + 4 <= room:
                names.insert(0, '…')
    spans = [(' ', muted)]
    for index, name in enumerate(names):
        if index:
            spans.append((gap, divider))
        project = index == 0 and root is not None and (len(names) > 1 or path == root)
        current = index == len(names) - 1
        spans.append((trim(name, room), accent if project else foreground if current else muted,
                      bool(project or current)))
    return field(2, spans)


def git_field(label, clean, muted, foreground):
    icon, branch, *tokens = label.split(' ')
    spans = [(icon + ' ', muted), (branch, foreground, True)]
    for token in tokens:
        colour = clean if token == '✓' else GIT_COLOURS.get(token[0], muted)
        spans.append((' ' + token[0], colour, True))
        if len(token) > 1:
            spans.append((token[1:], colour, True))
    return field(3, spans)


def sample_cpu():
    values = list(map(int, Path('/proc/stat').read_text().splitlines()[0].split()[1:9]))
    return sum(values), values[3] + values[4]


def telemetry():
    """One shared CPU/GPU sample per second, including across tmux clients."""
    cache = Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'kael-terminal' / 'tmux'
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (cache / 'telemetry.json').open('a+') as state:
        fcntl.flock(state, fcntl.LOCK_EX)
        state.seek(0)
        try:
            previous = json.load(state)
            if not isinstance(previous, dict):
                previous = {}
        except ValueError:
            previous = {}
        now = time.monotonic()
        age = now - previous.get('time', -10)
        if 0 <= age < 0.85 and 'cpu' in previous and 'gpu' in previous:
            return previous['cpu'], previous['gpu']
        total, idle = sample_cpu()
        if not 0 < age < 4 or 'total' not in previous or 'idle' not in previous:
            previous = {'total': total, 'idle': idle}
            time.sleep(0.08)
            total, idle = sample_cpu()
        elapsed = total - previous['total']
        load = 100 * (1 - (idle - previous['idle']) / elapsed) if elapsed > 0 else 0
        cpu = previous.get('cpu', [])[-19:] + [max(0, min(100, round(load)))]
        # Back off a missing driver across clients, even in one-shot mode.
        retry = previous.get('gpu_retry', 0)
        if not 0 < retry - now <= 30:
            usage = gpu_usage()
            retry = now + 30 if usage is None else 0
        else:
            usage = None
        if usage is None:
            usage = amd_usage()
        gpu = [] if usage is None else previous.get('gpu', [])[-19:] + [usage]
        state.seek(0)
        state.truncate()
        json.dump(dict(time=now, total=total, idle=idle, cpu=cpu, gpu=gpu, gpu_retry=retry), state)
        return cpu, gpu


_sampling_pool = None
_pending_sample = None
_latest_sample = ([], [])


def resource_history():
    """Never make a shared bar wait for a GPU command or the first CPU interval."""
    global _pending_sample, _latest_sample
    if _sampling_pool is None:
        return telemetry()
    if _pending_sample is not None and _pending_sample.done():
        completed, _pending_sample = _pending_sample, None
        _latest_sample = completed.result()
    if _pending_sample is None:
        _pending_sample = _sampling_pool.submit(telemetry)
    return _latest_sample


def sparkline(history, gpu=False):
    # Keep the value right-aligned without padding it. Each freed character
    # cell carries two additional readings, always cropped at the oldest end.
    columns = 12 - len(f'{history[-1]}%')
    values = ([None] * (2 * columns) + history)[-2 * columns:]
    left = (0, 0x40, 0x44, 0x46, 0x47)
    right = (0, 0x80, 0xa0, 0xb0, 0xb8)
    text, styled = '', ''
    for a, b in zip(values[::2], values[1::2]):
        if b is None:
            text += '·'
            styled += '#[fg=#48533e]·'
            continue
        # The bottom dot is a faint baseline at zero. Colour channels
        # preserve the two exact values for Tabby, including missing history.
        aa = -1 if a is None else a
        bits = left[0 if a is None else 1 + a * 4 // 101] | right[1 + b * 4 // 101]
        bar = chr(0x2800 + bits)
        tint = f'#62{155 + b:02x}{125 + aa:02x}' if gpu else f'#{130 + aa:02x}{155 + b:02x}78'
        text += bar
        styled += f'#[fg={tint}]{bar}'
    return text + ' ', styled + ' '


def amd_usage():
    loads = []
    for path in Path('/sys/class/drm').glob('card[0-9]*/device/gpu_busy_percent'):
        try:
            load = int(path.read_text())
            if 0 <= load <= 100:
                loads.append(load)
        except (ValueError, OSError):
            continue
    return max(loads, default=None)


def gpu_usage():
    """Return the highest reported NVIDIA GPU utilization, if available."""
    try:
        output = subprocess.check_output(
            ['nvidia-smi', '--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'],
            text=True, encoding='utf-8', errors='replace', stderr=subprocess.DEVNULL, timeout=1,
        )
    except (OSError, subprocess.SubprocessError):
        return None

    percentages = []
    for line in output.splitlines():
        try:
            percent = int(line)
        except ValueError:
            continue
        if 0 <= percent <= 100:
            percentages.append(percent)
    return max(percentages, default=None)


def memory_info():
    info = {}
    for line in Path('/proc/meminfo').read_text().splitlines():
        key, value = line.split(':', 1)
        info[key] = int(value.split()[0])
    info.setdefault('MemAvailable', sum(info.get(k, 0) for k in ('MemFree', 'Buffers', 'Cached')))
    return info


def memory_usage(info=None):
    if info is None:
        info = memory_info()
    total, available = info['MemTotal'], info['MemAvailable']
    return max(0, min(100, round((total - available) * 100 / total)))


def git_root(path):
    return next((d for d in (path, *path.parents) if (d / '.git').exists()), None)


def git_metadata(path):
    directory = git_root(path)
    if directory:
        metadata = directory / '.git'
        if metadata.is_file():
            try:
                content = metadata.read_text().strip()
                if content.startswith('gitdir: '):
                    metadata = directory / content[8:]
            except OSError:
                return None
        if metadata.is_dir():
            return metadata
    return None


def git_provider(git, path, branch):
    # Resolve the tracked remote locally, including Git's insteadOf rewrites.
    def query(*args):
        return subprocess.check_output(
            [git, '-C', str(path), *args], stderr=subprocess.DEVNULL,
            timeout=0.25, encoding='utf-8', errors='replace').rstrip('\n')

    try:
        remote = query('config', '--get', f'branch.{branch}.remote')
        if not remote or remote == '.':
            return ''
        url = query('remote', 'get-url', '--', remote)
        if '://' in url:
            host = urlsplit(url).hostname or ''
        else:
            match = re.fullmatch(r'(?:[^/@:]+@)?([^/:]+):.+', url)
            host = match[1] if match else ''
        for provider, icon in (('gitlab', ''), ('github', '')):
            if re.search(rf'(?:^|[.-]){provider}(?:[.-]|$)', host.lower()):
                return icon
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return ''


def git_status(path, details=None):
    metadata = git_metadata(path)
    if metadata is None:
        return '-', '', ''
    git = shutil.which('git')
    if git:
        try:
            proc = subprocess.run(
                [git, '--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', str(path),
                 'status', '--porcelain=v2', '--branch', '--untracked-files=all', '--ignore-submodules=dirty'],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                encoding='utf-8', errors='replace', timeout=1.2,
                env=dict(os.environ, GIT_OPTIONAL_LOCKS='0'))
            if proc.returncode == 0:
                branch, oid = '', ''
                tracking = False
                conflicts = deleted = modified = staged = untracked = ahead = behind = 0
                for line in proc.stdout.splitlines():
                    if line.startswith('# branch.head '):
                        branch = line[14:]
                    elif line.startswith('# branch.oid '):
                        oid = line[13:8+13]
                    elif line.startswith('# branch.upstream '):
                        tracking = True
                        if details is not None:
                            details["upstream"] = line[18:]
                    elif line.startswith('# branch.ab '):
                        a, b = line[12:].split()
                        ahead, behind = int(a), abs(int(b))
                    elif line.startswith(('1 ', '2 ')):
                        # Porcelain v2 XY records index and working tree independently.
                        index, worktree = line[2:4]
                        deleted += 'D' in (index, worktree)
                        staged += index not in '.D'
                        modified += worktree not in '.D'
                    elif line.startswith('u '):
                        conflicts += 1
                    elif line.startswith('? '):
                        untracked += 1
                if branch == '(detached)':
                    branch = '@' + oid
                counts = (('=', conflicts), ('−', deleted), ('!', modified), ('+', staged),
                          ('?', untracked), ('⇡', ahead), ('⇣', behind))
                suffix = ' '.join(f'{symbol}{n}' for symbol, n in counts if n)
                icon = git_provider(git, path, branch) if tracking else ''
                return safe(branch or '?'), suffix, icon
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
    # Firmware may lack git. Read HEAD, but mark working-tree state as unknown.
    try:
        head = (metadata / 'HEAD').read_text().strip()
        branch = head.removeprefix('ref: refs/heads/') if head.startswith('ref: refs/heads/') else '@' + head[:8]
        return safe(branch), '?', ''
    except OSError:
        return '?', '?', ''


def git_label(branch, suffix, limit, provider=''):
    # Keep counts whole and reserve room for the branch when space is tight.
    state = suffix or '✓'
    available = limit - width(' ')
    conflict = suffix.split(' ', 1)[0] if suffix.startswith('=') else ''
    minimum = min(12, width(branch), max(1, available - 1 - width(conflict or '…')))
    if provider and width(state) + 3 + minimum <= available:
        state += ' ' + provider
    while width(state) + 1 + minimum > available:
        if ' ' not in state:
            state = conflict or '…'
            if width(state) > available - 2:
                state = '=!'
            break
        state = state.rsplit(' ', 1)[0] + '…'
    room = available - width(state) - 1
    if width(branch) > room and '/' in branch and width(branch.rsplit('/', 1)[1]) + 2 <= room:
        branch = '…/' + branch.rsplit('/', 1)[1]
    return ' ' + trim(branch, room, tail='/' in branch) + ' ' + state


def human_size(size):
    value = float(size)
    for unit in ('B', 'KB', 'MB', 'GB', 'TB'):
        if value < 1024 or unit == 'TB':
            return f'{value:.0f} {unit}' if unit == 'B' else f'{value:.1f} {unit}'
        value /= 1024


def preview_rows(kind, path, columns, rows):
    room = max(16, columns - 6)
    if kind != 'path':
        limit = {'git': 60, 'clock': 28}.get(kind, 36)
        room = min(limit, room)
    height = max(3, min(14, rows - 3))
    accent, text, muted = '#b1e969', '#dce5d3', '#a5bb8b'

    def literal(value):
        return safe(value).replace('|', '｜')

    def pair(key, value, colour=text, *, tail=False):
        return paint(key + '  ', muted) + paint(trim(literal(value), room - width(key) - 2, tail=tail), colour)

    if kind == 'clock':
        import calendar
        from datetime import datetime

        now = datetime.now().astimezone()
        weekdays = '一二三四五六日'
        if room < 28 or height < 4:
            return [paint(now.strftime('%Y-%m-%d') + ' 周' + weekdays[now.weekday()], accent, True),
                    pair('时间', now.strftime('%H:%M:%S')), pair('时区', now.strftime('UTC%z'))]
        result = [paint(now.strftime('%Y-%m-%d  %H:%M:%S'), accent, True) +
                  paint('  周' + weekdays[now.weekday()], text),
                  pair('时区', now.strftime('%Z  UTC%z')),
                  paint(' ' + '  '.join(weekdays[:5]), muted) +
                  paint('  六  日', '#d7c183')]
        weeks = calendar.Calendar().monthdayscalendar(now.year, now.month)
        # Keep today visible even when the last weeks would be clipped.
        current = next(i for i, week in enumerate(weeks) if now.day in week)
        count = height - 3
        start = max(0, current + 1 - count)
        for week in weeks[start:start + count]:
            cells = []
            for i, day in enumerate(week):
                if day == now.day:
                    cells.append(paint(f'[{day:2}]', accent, True))
                else:
                    cells.append(paint(f' {day:2} ' if day else '    ', text if i < 5 else '#d7c183'))
            result.append(''.join(cells))
        return result[:height]

    if kind == 'host':
        import pwd

        system = os.uname()
        uid = os.geteuid()
        try:
            user = pwd.getpwuid(uid).pw_name
        except KeyError:
            user = '—'
        minutes = int(float(Path('/proc/uptime').read_text().split()[0])) // 60
        return [pair('用户', user, accent), pair('主机', system.nodename),
                pair('UID', uid), pair('架构', system.machine),
                pair('内核', system.release),
                pair('运行', f'{minutes // 1440} 天 {minutes // 60 % 24} 小时 {minutes % 60} 分')][:height]

    if kind in ('memory', 'disk', 'load'):
        from monitor import heat_bar, heat_colour

        def gauge(label, percent, value):
            return (paint(label + '  ', muted) +
                    heat_bar(percent, max(2, room - width(label) - width(value) - 4)) +
                    paint('  ' + value, '#' + heat_colour(percent), True))

        if kind == 'load':
            cores = os.cpu_count() or 1
            return [pair('逻辑核', cores, accent)] + [
                gauge(f'{period:2} 分', value * 100 / cores, f'{value:.2f}')
                for period, value in zip((1, 5, 15), os.getloadavg())
            ] + [paint('计入可运行和不可中断等待的任务', muted),
                 paint('满格表示负载达到逻辑核数', muted)]

        if kind == 'disk':
            total, used, free = shutil.disk_usage(path)
            percent = round(used * 100 / (used + free))
            result = [gauge('占用', percent, f'{percent}%'), pair('挂载点', path),
                      pair('总量', human_size(total)), pair('已用', human_size(used)),
                      pair('可用', human_size(free), accent)]
            stat = os.statvfs(path)
            if stat.f_files:
                pct = round(100 * (stat.f_files - stat.f_ffree) / stat.f_files)
                result.append(gauge('Inode', pct, f'{pct}%'))
            result.append(paint('左键分析目录占用 · 右键实时监控', accent))
            return result[:height]

        info = memory_info()
        total, available = info['MemTotal'], info['MemAvailable']
        percent = memory_usage(info)
        result = [gauge('内存', percent, f'{percent}%'),
                  pair('已用', human_size((total - available) * 1024) + ' / ' + human_size(total * 1024)),
                  pair('可用', human_size(available * 1024), accent),
                  pair('缓存', human_size(info.get('Cached', 0) * 1024))]
        swap = info.get('SwapTotal', 0)
        if swap:
            used = swap - info['SwapFree']
            pct = round(100 * used / swap)
            result.extend([gauge('交换', pct, f'{pct}%'),
                           pair('已用', human_size(used * 1024) + ' / ' + human_size(swap * 1024))])
        else:
            result.append(pair('交换', '未启用'))
        result.append(paint('左键分析程序占用 · 右键实时监控', accent))
        return result[:height]

    root = git_root(path)
    if kind == 'path':
        try:
            stat = path.lstat()
        except OSError:
            return [paint('路径已不可用', '#e6a091')]
        linked = path.is_symlink()
        path_root = root or (Path.home() if path.is_relative_to(Path.home()) else Path('/'))
        relative = path.relative_to(path_root)
        breadcrumb = [path_root.name or '/'] + list(relative.parts)
        if path_root == Path.home():
            breadcrumb[0] = '~'
        # Keep root and leaf visible, collapsing only middle components.
        crumb = ' › '.join(literal(part) for part in breadcrumb)
        if width(crumb) > room:
            leaf = literal(breadcrumb[-1])
            head = literal(breadcrumb[0])
            crumb = head + ' › … › ' + trim(leaf, max(1, room - width(head + ' › … › ')))
        result = [paint(trim(crumb, room), accent, True)]
        result.append(pair('路径', str(path), tail=True))
        if root:
            result.append(pair('仓库', literal(str(root)), accent))
            branch, _, _ = git_status(path)
            if branch not in ('-', '?'):
                result.append(pair('分支', branch, accent))
        # A hard entry cap bounds work regardless of directory size.
        total_bytes = 0
        scanned = 0
        pending = [(path, 0)]
        while pending and scanned < 2000:
            directory, depth = pending.pop()
            try:
                with os.scandir(directory) as entries:
                    for entry in entries:
                        scanned += 1
                        try:
                            if entry.is_symlink():
                                continue
                            if entry.is_file(follow_symlinks=False):
                                total_bytes += entry.stat(follow_symlinks=False).st_size
                            elif entry.is_dir(follow_symlinks=False) and depth < 32:
                                pending.append((Path(entry.path), depth + 1))
                        except OSError:
                            pass
                        if scanned >= 2000:
                            break
            except OSError:
                pass
        size_text = ('≥' if pending or scanned >= 2000 else '') + human_size(total_bytes)
        stamp = time.strftime('%Y-%m-%d %H:%M', time.localtime(stat.st_mtime))
        result.append(pair('大小', size_text + (' · 最多 2000 项' if pending or scanned >= 2000 else '')))
        result.append(pair('修改', stamp))
        if linked:
            result.append(pair('链接', literal(os.readlink(path)), '#79bfff'))
        else:
            result.append(pair('类型', '目录'))
        if len(result) + 1 < height:
            result.append(paint('点击路径可复制到剪贴板', muted))
        return result[:height]

    details = {}
    branch, suffix, provider = git_status(path, details)
    if branch == '-':
        return ['当前目录不在 Git 仓库中']
    result = [pair('分支', branch, accent)]
    if root:
        result.append(pair('仓库', root.name))
    upstream = details.get('upstream', '未设置' if suffix != '?' else '未知')
    result.append(pair('上游', trim(upstream, room - 8)) + (' ' + provider if provider else ''))
    if suffix == '?':
        result.append(paint('暂时无法读取工作区状态', muted))
    else:
        counts = []
        for token in suffix.split():
            name = GIT_NAMES[token[0]]
            counts.append(paint(name + ' ', GIT_COLOURS[token[0]]) +
                           paint(token, GIT_COLOURS[token[0]], True))
        if not any(token[0] not in '⇡⇣' for token in suffix.split()):
            result.append(paint('✓', accent, True) + paint(' 工作区干净', accent))
        group, used = [], 0
        for count in counts:
            size = width(re.sub(r'#\[[^]]*\]', '', count))
            if group and (len(group) == 2 or used + 4 + size > room):
                result.append('    '.join(group))
                group, used = [], 0
            group.append(count)
            used += size
        if group:
            result.append('    '.join(group))
    try:
        log = subprocess.check_output(
            ['git', '--no-optional-locks', '-C', str(path), 'log', '-3',
             '--format=%h %s'],
            stderr=subprocess.DEVNULL, timeout=0.5, encoding='utf-8',
            errors='replace')
    except (OSError, subprocess.SubprocessError):
        log = ''
    if log and len(result) + 1 < height:
        result.append(paint('最近提交 ' + '─' * max(0, room - 9), '#929e85'))
        for line in log.splitlines()[:height - len(result) - 1]:
            oid, _, subject = literal(line).partition(' ')
            result.append(paint(oid + ' ', muted) +
                          paint(trim(subject, room - width(oid) - 1), text))
    return result[:height]


def cli_at_pid(pid):
    proc = Path('/proc') / str(pid)
    try:
        argv = (proc / 'cmdline').read_bytes().split(b'\0', 2)
        executable = Path(os.readlink(proc / 'exe')).name
    except OSError:
        return ''

    command = Path(os.fsdecode(argv[0])).name
    for name in ('codex', 'claude'):
        if executable in (name, name + '.exe') or command in (name, name + '.exe'):
            return name

    if executable in ('node', 'nodejs', 'bun') and len(argv) > 1:
        launcher = os.fsdecode(argv[1])
        for name, package in (('codex', '@openai/codex'), ('claude', '@anthropic-ai/claude-code')):
            if Path(launcher).name == name or f'/{package}/' in '/' + launcher:
                return name
    return ''


def pane_process_groups(pane_pid):
    # Skip the parenthesized command before reading the session ID and foreground PGID.
    fields = (Path('/proc') / str(pane_pid) / 'stat').read_bytes().rpartition(b')')[2].split()
    return int(fields[3]), int(fields[5])


def foreground_processes(pane_pid):
    session, foreground = pane_process_groups(pane_pid)
    if foreground <= 0:
        return
    yield foreground
    # An idle interactive shell owns its own foreground process group.
    if foreground == int(pane_pid):
        proc = Path('/proc') / str(foreground)
        if (proc / 'comm').read_text().strip() in ('zsh', 'bash', 'fish', 'dash', 'sh'):
            # Non-interactive wrappers may keep children in the shell group.
            try:
                if not (proc / 'task' / str(foreground) / 'children').read_bytes().strip():
                    return
            except OSError:
                pass
    # Shell and package runners may lead the group while the application is a child.
    members = subprocess.check_output(
        ['/usr/bin/ps', '-s', str(session), '-o', 'pid=,pgid='],
        text=True, stderr=subprocess.DEVNULL, timeout=0.5,
    )
    for line in members.splitlines():
        pid, group = map(int, line.split())
        if group == foreground and pid != foreground:
            yield pid


def foreground_cli(pane_pid):
    try:
        for pid in foreground_processes(pane_pid):
            brand = cli_at_pid(pid)
            if brand:
                return brand
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        pass
    return ''


TRAINING_LAUNCHERS = {'torchrun', 'deepspeed'}
TRAINING_LAUNCHER_MODULES = {'torch.distributed.run', 'torch.distributed.launch', 'deepspeed.launcher.runner'}
TRAINING_ENTRYPOINT = r'(?:train(?:[_-].+)?|.+[_-]train|fine[_-]?tune(?:[_-].+)?)'
TRAINING_SCRIPTS = re.compile(TRAINING_ENTRYPOINT + r'\.py')


def training_at_pid(pid):
    proc = Path('/proc') / str(pid)
    try:
        argv = [os.fsdecode(arg) for arg in (proc / 'cmdline').read_bytes().rstrip(b'\0').split(b'\0')]
        program = Path(argv[0]).name
        args = iter(argv[1:])
        if re.fullmatch(r'python(?:[0-9.]+)?', program):
            for arg in args:
                if arg == '-m':
                    module = next(args, '')
                    name = module.rsplit('.', 1)[-1]
                    return module in TRAINING_LAUNCHER_MODULES or re.fullmatch(TRAINING_ENTRYPOINT, name) is not None
                if arg in ('-c', '-'):
                    return False
                if arg in ('-W', '-X'):
                    next(args, None)
                elif not arg.startswith('-'):
                    entry = Path(arg)
                    program = entry.name
                    if TRAINING_SCRIPTS.fullmatch(program):
                        return True
                    if program in ('evaluate.py', 'eval.py'):
                        return 'box_avoid' in (proc / 'cwd' / entry).resolve().parts
                    break
        if program in TRAINING_LAUNCHERS:
            return True
        if program == 'accelerate' and next(args, '') == 'launch':
            return any(TRAINING_SCRIPTS.fullmatch(Path(arg).name) for arg in args)
    except (OSError, ValueError, IndexError, RuntimeError):
        pass
    return False


def foreground_training(pane_pid):
    try:
        return any(training_at_pid(pid) for pid in foreground_processes(pane_pid))
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return False


def adb_shell_command(pid):
    argv = (Path('/proc') / str(pid) / 'cmdline').read_bytes().rstrip(b'\0').split(b'\0')
    args = iter(argv[1:])
    for arg in args:
        if arg in (b'-s', b'-t', b'-H', b'-P', b'-L'):
            next(args, None)
        elif arg in (b'-a', b'-d', b'-e', b'--exit-on-write-error') or arg.startswith(
            (b'-s', b'-t', b'-H', b'-P', b'wait-for-')
        ):
            continue
        else:
            return arg == b'shell'
    return False


def remote_terminal(pane_pid, tty, command):
    try:
        fd = os.open(tty, os.O_RDONLY | os.O_NOCTTY | os.O_NONBLOCK)
        try:
            local_flags = termios.tcgetattr(fd)[3]
        finally:
            os.close(fd)
        # Interactive clients take over the local TTY in raw mode.
        if local_flags & (termios.ICANON | termios.ECHO | termios.ISIG):
            return False
        if command == 'adb':
            _, foreground = pane_process_groups(pane_pid)
            return foreground > 0 and adb_shell_command(foreground)
        return command in ('ssh', 'mosh-client', 'dbclient')
    except (OSError, termios.error, ValueError, IndexError):
        return False


def accent_palette(accent):
    rgb = bytes.fromhex(accent)
    backgrounds = []
    for tint in (0.09, 0.19, 0.28):
        background = bytes(round(19 + (channel - 19) * tint) for channel in rgb)
        backgrounds.append('#' + background.hex())
    linear = [value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4
              for value in (channel / 255 for channel in rgb)]
    luminance = sum(weight * value for weight, value in zip((0.2126, 0.7152, 0.0722), linear))
    foreground = '#17210f' if luminance >= 0.22 else '#f4f4f4'
    return ' '.join([*backgrounds, foreground])


def right_colours(accent):
    # Icon labels, data, path and clock, clean Git, and separators.
    colours = ('#929e85', '#dce5d3', '#a5bb8b', '#b1e969', '#48533e')
    if not re.fullmatch(r'[0-9a-fA-F]{6}', accent) or accent.lower() == 'b1e969':
        return colours

    def to_hls(rgb):
        return colorsys.rgb_to_hls(*(channel / 255 for channel in bytes.fromhex(rgb)))

    local_hue, _, _ = to_hls('b1e969')
    focus_hue, _, focus_saturation = to_hls(accent)
    rotation = focus_hue - local_hue
    themed = []
    for colour in colours:
        hue, lightness, saturation = to_hls(colour[1:])
        rgb = colorsys.hls_to_rgb((hue + rotation) % 1, lightness, saturation if focus_saturation else 0)
        themed.append('#' + bytes(round(channel * 255) for channel in rgb).hex())
    return tuple(themed)


def codex_panes(heights=None):
    """One foreground job per pane, including npm launchers and linked windows."""
    result = {}
    rows = subprocess.check_output(
        ['tmux', 'list-panes', '-a', '-F',
         '#{session_id}:#{window_id}.#{pane_id} #{pane_pid} #{pane_current_command} #{pane_height}'],
        text=True, stderr=subprocess.DEVNULL, timeout=1)
    for row in rows.splitlines():
        fields = row.split()
        if len(fields) not in (3, 4) or fields[2] not in ('codex', 'codex.exe', 'node', 'nodejs', 'bun'):
            continue
        target, pid = fields[:2]
        if not re.fullmatch(r'\$\d+:@\d+\.%\d+', target) or not pid.isdecimal():
            continue
        try:
            for process in foreground_processes(pid):
                if cli_at_pid(process) == 'codex':
                    pane = target.split('.')[1]
                    result.setdefault(pane, (target, process))
                    if heights is not None and len(fields) == 4 and fields[3].isdecimal():
                        heights[pane] = int(fields[3])
                    break
        except (OSError, ValueError, IndexError, subprocess.SubprocessError):
            continue
    return result


def activity(screen):
    footer = screen.casefold()
    if 'enter to confirm' in footer or 'would you like to run' in footer or '按回车确认' in footer:
        return '待确认'
    if 'esc to interrupt' in footer or 'esc 中断' in footer:
        return '执行中'
    return '在线'


def codex_counts():
    heights = {}
    panes = codex_panes(heights)
    busy = waiting = 0
    # Slow or disappearing panes must not hold up the entire status bar.
    deadline = time.monotonic() + .2
    for pane in panes:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        try:
            start = str(max(0, heights.get(pane, 0) - 14))
            screen = subprocess.check_output(['tmux', 'capture-pane', '-p', '-S', start, '-t', pane],
                                             text=True, stderr=subprocess.DEVNULL, timeout=remaining)
            state = activity(' '.join(screen.splitlines()[-14:]))
            busy += state == '执行中'
            waiting += state == '待确认'
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
    return len(panes), busy, waiting


def codex_field(online, busy, waiting, room, muted, done=0, failed=0):
    mint, green, gold = '#85e6bd', '#b1e969', '#e4bd76'
    tone = gold if waiting else green if busy else mint if online and online != '—' else muted
    spans = [('󸂀 ', muted, False), (str(online), tone, True)]
    # Keep the count next to the brand. Prioritize approvals when space is tight.
    remaining = room - sum(width(text) for text, *_ in spans)
    for count, mark, colour in ((waiting, '◆', gold), (failed, '!', '#ff746c'), (done, '✓', mint), (busy, '▶', green)):
        label = f' {mark}{count}'
        if count and width(label) <= remaining:
            spans.append((label, colour, True))
            remaining -= width(label)
    return field(4, spans)


_repositories = {}
_shared = False


def file_stamp(path):
    try:
        stat = path.stat()
        return stat.st_ino, stat.st_mtime_ns, stat.st_size
    except OSError:
        return None


def sampled_git(path, root):
    if not _shared or root is None:
        return git_status(path)
    metadata = git_metadata(root)
    if not metadata:
        return git_status(path)
    signature = tuple(file_stamp(metadata / name) for name in ('HEAD', 'index', 'config'))
    now = time.monotonic()
    cached = _repositories.get(root)
    if cached and now < cached[0] and cached[2] == signature:
        return cached[1]
    value = git_status(path)
    # Slow repositories get a longer recovery interval. Explicit hover
    # actions still query fresh data and never share abbreviated results.
    elapsed = time.monotonic() - now
    if len(_repositories) >= 32:
        _repositories.pop(next(iter(_repositories)))
    _repositories[root] = now + min(5, max(.75, elapsed * 10)), value, signature
    return value


def render(path_string, columns, disk, session='', accent='', online=None, busy=0, waiting=0, done=0, failed=0):
    path = Path(path_string).resolve()
    root = git_root(path)
    branch, suffix, provider = sampled_git(path, root)
    try:
        cpu_history, gpu_history = resource_history()
    except (OSError, ValueError, KeyError, TypeError):
        cpu_history, gpu_history = [], []
    cpu = f'{cpu_history[-1]}%' if cpu_history else '?'
    try:
        memory = str(memory_usage()) + '%'
    except (OSError, ValueError, KeyError):
        memory = '?'
    try:
        usage = shutil.disk_usage(disk)
        disk_pct = str(round(usage.used * 100 / (usage.used + usage.free))) + '%'
    except (OSError, ZeroDivisionError):
        disk_pct = '?'
    # Budget for the session, an active prefix indicator and window list.
    session_limit = 6 if columns < 70 else 12
    budget = max(0, columns - min(session_limit, width(safe(session))) - 14 - max(12, columns // 5))
    muted, foreground, path_colour, clean, divider = right_colours(accent)
    highlight = '#' + accent if re.fullmatch('[0-9a-fA-F]{6}', accent) else clean
    amber, red = '#d7c183', '#e6a091'

    def resource(icon, label, value, history=None):
        colour = muted
        if value.endswith('%'):
            percent = int(value[:-1])
            colour = red if percent >= 90 else amber if percent >= 75 else foreground
        title = icon + ' ' + (label + ' ' if columns >= 160 else '')
        chart, styled = sparkline(history, label == 'GPU') if history else ('', '')
        target = {'CPU': 0, 'GPU': 1, 'MEM': 5, 'DSK': 6}[label]
        return (title + chart + value,
                f'#[range=control|{target}]#[fg={muted},nobold]{title}{styled}'
                f'#[fg={colour}]{value}#[default]#[range=right]')

    hostname = trim(safe(os.uname().nodename.split('.')[0]), 22)
    clock = time.strftime(' %m-%d   %H:%M' if columns >= 140 else ' %H:%M')
    clock_part = field(9, [(clock + ' ', path_colour)])
    optional = [('cpu', resource('', 'CPU', cpu)),
                ('memory', resource('', 'MEM', memory)),
                ('disk', resource('', 'DSK', disk_pct)),
                ('host', field(8, [(' ' + hostname, muted)]))]
    if gpu_history:
        optional.insert(1, ('gpu', resource('󰢮', 'GPU', f'{gpu_history[-1]}%')))
    if columns >= 190:
        optional.insert(-1, ('load', field(7, [(' ' + '%.2f' % os.getloadavg()[0], muted)])))
    # Retain directory/Git first; progressively remove lower-priority telemetry.
    def ending_width():
        return sum(width(part[0]) + 3 for _, part in optional) + width(clock_part[0]) + 3

    # Prefer graphs over load/host/disk when space permits. Keep memory,
    # window labels and path/Git ahead of the decorative charts.
    desired_git = min(40, 3 + min(16, width(branch)) + width(suffix or '✓') + (2 if provider else 0))
    desired_path = min(32, 2 + width(path.name))
    if root and root != path:
        desired_path = min(32, desired_path + width(root.name) + (3 if path.parent == root else 7))
    project_room = max(32, desired_git + desired_path + 3) if branch != '-' else 32
    if online is not None:
        room = budget - 20 - width(clock_part[0]) - 6
        badge = codex_field(online, busy, waiting, room, muted, done, failed)
        if width(badge[0]) <= room:
            optional.insert(0, ('codex', badge))
    plain = optional
    if columns >= 120:
        charts = {'cpu': ('', cpu_history), 'gpu': ('󰢮', gpu_history)}
        optional = list(plain)
        for i, (name, _) in enumerate(optional):
            if name in charts and charts[name][1]:
                icon, history = charts[name]
                optional[i] = (name, resource(icon, name.upper(), f'{history[-1]}%', history))
        for name in ('load', 'host', 'disk'):
            if ending_width() + project_room <= budget:
                break
            optional = [(key, part) for key, part in optional if key != name]
        if ending_width() + project_room > budget:
            optional = plain
    for name in ('load', 'host', 'disk', 'memory', 'gpu', 'cpu'):
        if ending_width() + project_room <= budget:
            break
        optional = [(key, part) for key, part in optional if key != name]

    # On small clients trade the clock for the branch and conflict warning.
    parts = []
    git_part = None
    if branch != '-' and budget >= 6 and budget - ending_width() < min(desired_git, 16):
        clock_part = ('', '')
    info_budget = max(0, budget - (ending_width() if clock_part[0] else 0))
    if branch != '-' and info_budget >= 6:
        reserve = min(desired_path + 3, max(9, info_budget - desired_git)) if info_budget >= 26 else 0
        branch_budget = min(40, info_budget - reserve, max(desired_git, (info_budget - 3) // 2))
        git_text = git_label(branch, suffix, branch_budget, provider)
        git_part = git_field(git_text, clean, muted, foreground)
        info_budget -= width(git_text) + 3
    if info_budget >= 4:
        parts.append(breadcrumbs(path, root, info_budget, highlight, muted, foreground, '#77846c'))
    if git_part:
        parts.append(git_part)
    parts.extend(part for _, part in optional)
    if clock_part[0]:
        parts.append(clock_part)
    separator = f'#[fg={divider},nobold] │ '
    result = separator.join(part[1] for part in parts)
    # Very small terminals still get a clock without stealing the window list.
    if 2 <= budget < 6 and suffix.startswith('='):
        warning = suffix.split()[0]
        return field(3, [(warning if width(warning) <= budget else '=!', GIT_COLOURS['='], True)])[1]
    if budget < width(clock_part[0]):
        return field(9, [(trim(time.strftime('%H:%M'), budget), path_colour)])[1]
    return result + '#[default]'


_counts = None


_last_poll = None


def poll_tasks(codex_data, home, state):
    global _last_poll
    if not _shared:
        return codex_data.poll(home, state)
    paths = [codex_data.latest(home, prefix) for prefix in ('state_', 'thread_history_')]
    paths.append(state / 'codex-sessions.sqlite')
    # Watch WAL commits as well as checkpoints. Periodic resampling also
    # handles time-based expiry and writer locks without database writes.
    signature = tuple((p, file_stamp(p), file_stamp(Path(str(p) + '-wal'))) for p in paths if p)
    now = time.monotonic()
    if _last_poll and _last_poll[0] == signature and now - _last_poll[1] < 5:
        return _last_poll[2]
    result = codex_data.poll(home, state)
    _last_poll = signature, now, result
    return result


def task_counts():
    global _counts
    now = time.monotonic()
    if _shared and _counts and now - _counts[0] < .75:
        return _counts[1]
    try:
        online, busy, waiting = codex_counts()
    except (OSError, ValueError, subprocess.SubprocessError):
        online, busy, waiting = '—', 0, 0
    done = failed = 0
    try:
        import codex_data
        home = Path(os.getenv('CODEX_HOME') or Path.home() / '.codex')
        state = Path(os.getenv('XDG_STATE_HOME') or Path.home() / '.local/state') / 'kael-terminal'
        tasks = poll_tasks(codex_data, home, state)
        if waiting and tasks.turns:
            import codex_sessions
            codex_sessions.snapshot(codex_sessions.history(home, True), {}, tasks)
        busy = max(busy, len(tasks.active) - waiting)
        if not tasks.muted:
            done = sum(kind == 'completed' for kind, _ in tasks.notices.values())
            failed = len(tasks.notices) - done
    except (ImportError, OSError, ValueError, sqlite3.Error):
        pass
    counts = online, busy, waiting, done, failed
    _counts = now, counts
    return counts


def query(args):
    argv = [__file__, *args]
    if len(argv) == 6 and argv[1] == '--hover':
        try:
            rows = preview_rows(argv[2], Path(argv[3]).resolve(), int(argv[4]), int(argv[5]))
        except (OSError, ValueError, KeyError, ZeroDivisionError):
            rows = ['暂时无法读取数据']
        return '|'.join([str(int(time.time())), *rows])
    elif len(argv) == 3 and argv[1] == '--accent-palette':
        if re.fullmatch(r'[0-9a-fA-F]{6}', argv[2]):
            return accent_palette(argv[2])
    elif len(argv) == 3 and argv[1] == '--training-terminal':
        pid = argv[2]
        return str(int(pid.isascii() and pid.isdecimal() and foreground_training(int(pid))))
    elif len(argv) == 5 and argv[1] == '--remote-terminal':
        pane_pid, tty, command = argv[2:]
        return str(int(remote_terminal(pane_pid, tty, command)))
    elif len(argv) == 4 and argv[1] == '--foreground-cli':
        pane_pid, command = argv[2:]
        if pane_pid.isascii() and pane_pid.isdecimal() and re.fullmatch(r'[\w.-]+', command, re.ASCII):
            brand = foreground_cli(int(pane_pid))
            if brand:
                # tmux may briefly reuse a job's output after focus moves to another pane.
                return f'{pane_pid}:{command}:{brand}'
    else:
        try:
            online, busy, waiting, done, failed = task_counts()
            return render(argv[1], max(1, int(argv[2] or '80')), *argv[3:],
                          online=online, busy=busy, waiting=waiting, done=done, failed=failed)
        except Exception:
            return ' status unavailable '


if __name__ == '__main__':
    result = query(sys.argv[1:])
    if result:
        print(result)
