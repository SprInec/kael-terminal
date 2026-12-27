"""Local Codex thread browser for a tmux popup. Never write to Codex state."""
from collections import Counter
from datetime import date
import codex_data as data
import codex_markdown
import codex_resume
import curses
import json
from dataclasses import dataclass, replace
import os
from pathlib import Path
import re
import shutil
import shlex
import sqlite3
import subprocess
import sys
import time

from status import activity, codex_panes, foreground_processes, paint, safe, trim, width

UUID = r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
HOME = Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex')
STATE = Path(os.environ.get('XDG_STATE_HOME') or Path.home() / '.local/state') / 'kael-terminal'


@dataclass
class Thread:
    id: str
    cwd: str
    title: str
    updated: int = 0
    model: str = ''
    branch: str = ''
    pinned: bool = False
    target: str = ''
    status: str = '历史'
    alias: str = ''
    archived: bool = False
    rollout: str = ''
    effort: str = ''
    tokens: int = 0
    background: bool = False
    notice: str = ''
    event: str = ''
    outcome: str = ''

    started: int = 0
    completed: int = 0
    duration_ms: int = None
    source: str = 'cli'
    location: str = ''
    hint: str = ''

    @property
    def identity(self):
        return (self.id, self.event)

    @property
    def live(self):
        return bool(self.target or self.background)

    @property
    def label(self):
        return self.alias or self.title or self.id


def history(home, include_exec=False):
    path = data.latest(home, 'state_')
    if not path:
        return []
    db = sqlite3.connect(data.uri(path), uri=True, timeout=.25)
    try:
        columns = {row[1] for row in db.execute('pragma table_info(threads)')}
        names = [f"nullif({key}, '')" for key in ('name', 'title', 'first_user_message') if key in columns]
        title = "coalesce(" + ','.join(names + ["''", "''"]) + ")"
        extras = [key if key in columns else "''" for key in ('model', 'git_branch', 'is_pinned', 'rollout_path', 'reasoning_effort', 'tokens_used')]
        sources = "'cli','vscode','exec'" if include_exec else "'cli','vscode'"
        sql = f"""select id,cwd,substr({title},1,240),updated_at,source,{','.join(extras)}
                  from threads where archived=0 and source in ({sources})
                  order by updated_at desc"""
        return [Thread(uid, cwd, ' '.join(text.split()), updated, model or '', branch or '', bool(pin),
                       rollout=path or '', effort=effort or '', tokens=tokens or 0, source=source)
                for uid, cwd, text, updated, source, model, branch, pin, path, effort, tokens in db.execute(sql)
                if re.fullmatch(UUID, uid) and os.path.isabs(cwd)]
    finally:
        db.close()


def preferences(change=None):
    if change is None and not (STATE / 'codex-sessions.sqlite').is_file():
        return {}
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    db = sqlite3.connect(STATE / 'codex-sessions.sqlite', timeout=.3)
    try:
        with db:
            db.execute('create table if not exists prefs(id text primary key, alias text, pin int, hidden int)')
            if change:
                db.execute('insert or replace into prefs values(?,?,?,?)',
                           (change.id, change.alias, change.pinned, change.archived))
            return {uid: (alias, pin, hidden) for uid, alias, pin, hidden in db.execute('select * from prefs')}
    finally:
        db.close()


def tmux(*args):
    result = subprocess.run(['tmux', *args], text=True, capture_output=True, timeout=3)
    if result.returncode:
        raise ValueError(result.stderr.strip() or 'tmux 操作失败')
    return result.stdout.strip()


def writer_id(pid, home):
    # Resolve only unambiguous open files. Multiple writers may include subagents.
    ids = set()
    for member in foreground_processes(pid):
        try:
            for fd in (Path('/proc') / str(member) / 'fd').iterdir():
                try:
                    path = Path(os.readlink(fd))
                except OSError:
                    continue
                if path.parent == home / 'thread-writer-locks' and re.fullmatch(UUID, path.stem):
                    ids.add(path.stem)
                elif home / 'sessions' in path.parents and path.name.startswith('rollout-'):
                    match = re.search(f'({UUID})[.]jsonl$', path.name)
                    if match:
                        ids.add(match[1])
        except OSError:
            continue
    return ids


def resumed_id(pid):
    """A resume argument names a thread, a fork argument names its parent."""
    try:
        args = (Path('/proc') / str(pid) / 'cmdline').read_bytes().decode(errors='replace').split('\0')
    except OSError:
        return ''
    for verb, uid in zip(args, args[1:]):
        if verb == 'resume' and re.fullmatch(UUID, uid):
            return uid
    return ''


def pane_location(pane):
    try:
        label = tmux('display-message', '-pt', pane, '#{window_index} #{pane_index}')
        if re.fullmatch(r'\d+ \d+', label):
            window, index = label.split()
            return f'窗口 {window}  ·  窗格 {index}'
    except (ValueError, OSError, subprocess.SubprocessError):
        pass
    return '窗格 ' + pane.lstrip('%')


def match_thread(rows, cwd, screen, pid, tasks, state):
    # The standalone TUI can delegate all writes to a shared app server.
    # Compare visible text locally, never store the pane or guess by recency.
    candidates = [r for r in rows.values() if r.cwd == cwd and not r.target and r.source != 'exec']
    active = [r for r in candidates if tasks and r.id in tasks.active]
    requested = resumed_id(pid)
    if requested in rows and not rows[requested].target and (not active or requested in tasks.active):
        return rows[requested]
    if state in ('执行中', '待确认') and len(active) == 1 and requested in ('', active[0].id):
        return active[0]
    # A picker-based resume has no UUID in argv. The app server keeps the
    # selected writer locked between turns. Never assign one lock to two panes.
    if state == '在线' and not requested and not active:
        locked = data.locked_writers(HOME, (r.id for r in candidates))
        if len(locked) == 1:
            return rows[locked.pop()]
    text = ''.join(screen.split())
    if len(text) < 16:
        return None
    matches = []
    try:
        with data.projection(HOME) as db:
            if db is None:
                return None
            for row in candidates[:12]:
                for (item,) in db.execute("""select item_json from thread_items where thread_id=?
                        and item_type in ('userMessage','agentMessage') order by rollout_ordinal desc limit 6""",
                                          (row.id,)):
                    role, value = data.message(json.loads(item))
                    if not role or not isinstance(value, str):
                        continue
                    compact = ''.join(value.split())
                    if len(compact) >= 16 and (compact[:48] in text or compact[-48:] in text):
                        matches.append(row)
                        break
    except (OSError, ValueError, sqlite3.Error, TypeError, AttributeError):
        return None
    return matches[0] if len(matches) == 1 else None


OUTCOMES = {'completed': '已完成', 'failed': '失败', 'interrupted': '已中断'}


def snapshot(records, prefs, tasks=None, results=None):
    rows = {r.id: replace(r) for r in records}
    panes = codex_panes()
    paths = {}
    for pane, (_, pid) in panes.items():
        try:
            paths[pane] = os.readlink(f'/proc/{pid}/cwd')
        except OSError:
            continue
    counts = Counter(paths.values())
    for pane, (target, pid) in panes.items():
        try:
            ids = writer_id(pid, HOME.resolve()) & rows.keys()
            screen = tmux('capture-pane', '-pt', pane)
            state = activity(' '.join(screen.splitlines()[-14:]))
            location = pane_location(pane)
            if len(ids) == 1 and not rows[next(iter(ids))].target:
                row = rows[ids.pop()]
            else:
                cwd = paths.get(pane)
                if not cwd:
                    continue
                row = match_thread(rows, cwd, screen, pid, tasks, state if counts[cwd] == 1 else '')
                if row is None:
                    row = rows[pane] = Thread(pane, cwd, location)
            row.target, row.status, row.location = target, state, location
        except (ValueError, OSError, subprocess.SubprocessError):
            continue
    for row in rows.values():
        if tasks:
            if row.id in tasks.active:
                row.started = tasks.active[row.id] or 0
                row.background = not row.target
                if row.status != '待确认':
                    row.status = '执行中'
            if row.status == '待确认' and row.id in tasks.turns:
                try:
                    data.note_approval(HOME, STATE, row.id, tasks.turns[row.id])
                except (OSError, sqlite3.Error):
                    pass
            if row.id in tasks.notices:
                row.notice = OUTCOMES.get(tasks.notices[row.id][0], '')
            if not row.live:
                row.status = OUTCOMES.get((results or {}).get(row.id), row.notice or '历史')
        row.alias, row.pinned, row.archived = prefs.get(row.id, ('', row.pinned, False))
    visible = (r for r in rows.values() if r.live or not tasks or r.id not in tasks.trash)
    return sorted(visible, key=lambda r: (r.status != '待确认', not r.pinned, not r.live, -r.updated))


def open_thread(row, directory, client, session, fork=False):
    if row and not fork and codex_resume.reuse(HOME, row.id, tmux, client):
        return
    if row and row.background and not fork:
        raise ValueError('任务在当前 tmux 服务之外运行，可按分叉键另开对话')
    if row and row.target and not fork:
        tmux('switch-client', '-c', client, '-t', row.target)
        return
    if not shutil.which('codex'):
        raise ValueError('找不到 codex，请检查 PATH')
    if not os.path.isdir(directory):
        raise ValueError('项目目录已移动或不可访问')
    launcher = 'codex'
    if Path(os.environ.get('TMUX', '').rsplit(',', 2)[0]).name == 'kael-borders-sixel':
        binary = Path(os.environ.get('XDG_DATA_HOME') or Path.home()/'.local/share') / 'kael-terminal/bin/codex-sixel'
        if os.access(binary, os.X_OK):
            launcher = str(binary)
    command = [launcher, '-C', directory]
    if row:
        if not re.fullmatch(UUID, row.id):
            raise ValueError('无效的会话 ID')
        command += ['fork' if fork else 'resume', row.id]
    tmux('new-window', '-t', session + ':', '-c', directory.replace('#', '##'), '-n', 'Codex', *command)


def relative_time(stamp, now=None):
    if not stamp:
        return '—'
    now = time.time() if now is None else now
    delta = max(0, int(now - stamp))
    if delta < 60:
        return '刚刚'
    if delta < 3600:
        return f'{delta // 60} 分钟前'
    days = (date.fromtimestamp(now) - date.fromtimestamp(stamp)).days
    if not days:
        return f'{delta // 3600} 小时前'
    if days == 1:
        return '昨天'
    return time.strftime('%m-%d' if days < 365 else '%Y-%m-%d', time.localtime(stamp))


def stamp(row, compact=False):
    if not row.updated:
        return '—'
    local = time.localtime(row.updated)
    today = local[:3] == time.localtime()[:3]
    return time.strftime('%H:%M' if today else '%m-%d' if compact else '%m-%d %H:%M', local)


# Starship Prompt Icons aliases fitted by build-yazi-icons.py. Each occupies
# one terminal cell and uses the following two spaces for ink and clearance.
ICONS = {
    '历史': '󳐺',
    'pin': '󳀅', 'folder': '󲗿', 'open': '󲗾', 'all': '󳃉', 'branch': '󲩨',
}


STATUS_MARKS = {'在线': '●', '执行中': '▶', '待确认': '◆', '已完成': '✓', '失败': '!', '已中断': '■'}


def status_label(state):
    return STATUS_MARKS[state] + ' ' + state


VIEWS = ('全部', '在线', '本地归档', '收藏', '已完成', '通知', '通知历史')


def draw_id(put, hits, y, columns, uid, colour, copied, hover=False):
    # Keep the full UUID in the hit target even when only a prefix fits.
    hint = '  ✓ 已复制' if copied else '  󳃅  复制' if hover else ''
    room = columns - 4
    if room < 24 or len(uid) + 3 <= room < len(uid) + 3 + width(hint):
        hint = ''
    label = trim('ID ' + uid, room - width(hint)) + hint
    put(y, 2, label, colour)
    for x in range(2, 2 + width(label)):
        hits['copy', y, x] = uid
    return 2 + width(label)


def age_group(row):
    if not row.updated:
        return '在线'
    days = (date.today() - date.fromtimestamp(row.updated)).days
    return '今天' if days <= 0 else '昨天' if days == 1 else '近七天' if days < 7 else '更早'


def duration(seconds):
    if seconds is None:
        return '—'
    hours, rest = divmod(max(0, int(seconds)), 3600)
    return f'{hours:02}:{rest // 60:02}:{rest % 60:02}'


def number(value):
    if not isinstance(value, (int, float)):
        return '—'
    for factor, unit in ((10**9, 'B'), (10**6, 'M'), (1000, 'K')):
        if value >= factor or (factor > 1000 and value >= factor * .99995):
            return f'{value / factor:.1f}'.removesuffix('.0') + unit
    return str(value)


def wrap(text, columns):
    line, used = '', 0
    for ch in safe(text):
        cells = width(ch)
        if used + cells > columns:
            yield line
            line, used = '', 0
        line += ch
        used += cells
    if line:
        yield line


class Workspace:
    def __init__(self):
        self.account = data.Account('账号未知')
        self.quotas = {}
        self.trash = {}
        self.projects = {}
        self.events = []
        self.options = {}
        self.expanded = False
        self.offset = 0
        self.scroll_limit = 0
        self.search = None
        self.detail_key = None
        self.info = {}
        self.right = 0
        self.collapsed = False
        self.focus_mode = False
        self.transcript = None
        self.groups = []
        self.folded = set()
        self.visits = {}
        self.stats_filter = ''
        self.hover = None
        self.drag = ''
        self.split = {}
        self.scroll_at = {}
        self.scroll_pos = {}
        self.today = date.today()

    def toggle(self, key):
        self.options = data.settings(STATE, key, '0' if self.options.get(key) == '1' else '1')

    def set_density(self):
        self.options = data.settings(STATE, 'density', 'compact' if self.spacious else 'roomy')

    def visit(self, path):
        if path:
            try:
                self.visits = data.visits(STATE, path)
            except (OSError, sqlite3.Error):
                self.visits[path] = time.time()

    def favorite(self, path):
        return self.projects.get(path, ('', False))[1]

    def name(self, path):
        return self.projects.get(path, ('', False))[0] or Path(path).name or path

    def timeline(self, rows):
        by_id = {r.id: r for r in rows}
        for uid, turn, kind, stamp, unread in self.events:
            row = by_id.get(uid)
            if not row:
                continue
            label = OUTCOMES.get(kind, '待确认' if kind == 'approval' else '—')
            yield replace(row, event=turn, outcome=label, updated=stamp, notice=label if unread else '')

    def filter(self, rows, view, query):
        hits = self.search.hits if self.search else {}
        needle = query.casefold()
        items = []
        for r in (self.timeline(rows) if view == 6 else rows):
            if self.stats_filter and not self.stat_match(r, self.stats_filter):
                continue
            if view == 2:
                if not r.archived or r.live:
                    continue
            elif view == 5:
                if not (r.notice or r.status == '待确认'):
                    continue
            elif view != 6 and not self.stats_filter and r.archived and not r.live:
                continue
            if view == 1 and not r.live:
                continue
            if view == 3 and not (r.pinned or self.favorite(r.cwd)):
                continue
            if view == 4 and r.status != '已完成':
                continue
            if needle and r.id not in hits and needle not in (
                    f'{r.label} {r.title} {r.cwd} {r.branch} {r.id} {self.name(r.cwd)}').casefold():
                continue
            items.append(r)
        if self.stats_filter == '今日完成':
            items.sort(key=lambda r: -r.completed)
        elif view == 5:
            items.sort(key=lambda r: (r.status != '待确认', -r.updated))
        elif self.options.get('dates') == '1':
            items.sort(key=lambda r: -r.updated)
        return items

    def stat_match(self, row, stat):
        if stat == '今日完成':
            return bool(row.completed and date.fromtimestamp(row.completed) == self.today)
        if stat == '在线':
            return row.live
        return row.status == stat

    def folders(self, items, cwd):
        latest = {} if cwd in self.trash else {cwd: 0}
        for r in items:
            latest[r.cwd] = max(latest.get(r.cwd, 0), r.updated)
        paths = sorted(latest, key=lambda p: -max(latest[p], self.visits.get(p, 0)))
        stars = [p for p in paths if self.favorite(p)]
        remaining = [p for p in paths if not self.favorite(p)]
        self.groups = [('收藏项目', stars), ('最近访问', remaining[:6]), ('其他项目', remaining[6:])]
        result = ['']
        for label, group in self.groups:
            if self.options.get('alpha') == '1':
                group.sort(key=lambda path: self.name(path).casefold())
            if label not in self.folded:
                result.extend(group)
        return result

    def sizes(self, w, h):
        if self.expanded or self.focus_mode:
            return 0, 0
        side = w >= 120 and h >= 16
        right = max(76, min(w - 38, round(w * self.split.get('right', .68)))) if side else w
        left = min(right - 46, max(20, round(w * self.split.get('left', min(35 / w, .29)))))
        return (left if right >= 72 and not self.collapsed else 0), right

    def scroll_thumb(self, name, pos, total, size):
        if total <= size:
            return None
        now = time.monotonic()
        if self.scroll_pos.get(name) != pos:
            self.scroll_pos[name] = pos
            self.scroll_at[name] = now
        elapsed = now - self.scroll_at[name]
        if elapsed >= 1.25:
            return None
        return round((size - 1) * pos / (total - size)), elapsed > .85

    def inspect(self, row):
        key = (row.identity, row.updated, int(time.monotonic()) if row.live else 0)
        if self.detail_key != key:
            if not self.detail_key or self.detail_key[0] != row.identity:
                self.offset = 0
            self.detail_key = key
            try:
                self.info = data.event_messages(HOME, row) if row.event else data.details(HOME, row)
            except (OSError, ValueError, sqlite3.Error):
                self.info = {}
        return self.info


def columns_line(values, room):
    span = room // len(values)
    return ''.join(trim(v, span - 1) + ' ' * (span - width(trim(v, span - 1))) for v in values).rstrip()


def meter(used, size, room, ui):
    ratio = min(1, max(0, used / size))
    tone = ui.CORAL if ratio >= .95 else ui.AMBER if ratio >= .8 else ui.JADE
    pct = f'{ratio * 100:.1f}%'
    yield '上下文' + ' ' * max(1, room - 6 - len(pct)) + pct, tone
    yield '╺' + '━' * (room - 2) + '╸', (tone, round(room * ratio))
    values = f'{number(used)} / {number(size)}'
    remaining = '剩余 ' + number(max(0, size - used))
    yield values + ' ' * max(1, room - width(values + remaining)) + remaining, ui.SECONDARY


def detail_lines(ui, row, workspace, room, compact=False):
    info = workspace.inspect(row)
    if row.event:
        yield row.outcome + '  ·  ' + ('未读' if row.notice else '已读'), ui.AMBER if row.notice else ui.JADE
        yield time.strftime('%Y-%m-%d  %H:%M:%S', time.localtime(row.updated)), ui.SECONDARY
    else:
        model = '    '.join(safe(v) for v in (info.get('model'), info.get('effort'), info.get('service_tier')) if v)
        yield safe(row.label), ui.INK
        yield model or '模型  —', ui.SECONDARY
        if not compact:
            branch = ICONS['branch'] + '  ' + safe(row.branch) + '   ·   ' if row.branch else ''
            yield branch + safe(workspace.name(row.cwd)), ui.SECONDARY
            yield '─' * room, ui.RULE
        used, size = info.get('used'), info.get('size')
        if size:
            yield from meter(used, size, room, ui)
        else:
            yield '上下文    —', ui.DIM
        total_tokens = number(info.get('total_tokens', info.get('total') or None))
        if not compact:
            yield '─' * room, ui.RULE
        yield 'Token 用量' + ' ' * max(1, room - 10 - len(total_tokens)) + total_tokens, ui.ACCENT
        yield columns_line(['输入', '输出', '缓存'], room), ui.SECONDARY
        yield columns_line([number(info.get(key)) for key in ('input_tokens', 'output_tokens', 'cached_input_tokens')], room), ui.TEXT
        start = row.started or info.get('start')
        running = row.status in ('执行中', '待确认') and start
        elapsed = time.time() - start if running else None
        last = info.get('duration')
        total = info.get('elapsed')
        total = total / 1000 + (elapsed or 0) if total is not None else elapsed
        if not compact:
            yield '─' * room, ui.RULE
        yield '运行时间', ui.ACCENT
        latest = elapsed if running else None if last is None else last / 1000
        yield columns_line(['本轮 ' + duration(latest), '累计 ' + duration(total)], room), ui.TEXT
        if row.background or row.target:
            yield row.location or '后台任务  ·  当前服务无对应窗格', ui.MINT
        yield '─' * room, ui.RULE
        yield '最近对话', ui.ACCENT
    match = workspace.search.hits.get(row.id) if workspace.search else None
    for title, text, color in (('搜索命中', match, ui.AMBER), ('你', info.get('user'), ui.ACCENT),
                               ('Codex', info.get('assistant'), ui.MINT)):
        if not text and title == '搜索命中':
            continue
        yield title, color
        if title == '搜索命中':
            for line in wrap(text, room):
                yield line, ui.TEXT
        else:
            yield from codex_markdown.render(text or '—', room, ui)


def conversation(ui, row, workspace, room):
    # Cache the wrapped transcript until the thread, its revision or the width changes.
    key = (row.identity, row.updated, room)
    if workspace.transcript and workspace.transcript[0] == key:
        return workspace.transcript[1]
    lines = [(safe(row.label), ui.INK), ('─' * room, ui.RULE)]
    try:
        if row.event:
            info = workspace.inspect(row)
            pairs = [(role, info[role]) for role in ('user', 'assistant') if role in info]
        else:
            with data.projection(HOME) as db:
                pairs = list(data.messages(db, HOME, row, chronological=True))
        for role, text in pairs:
            lines.append(('你', ui.ACCENT) if role == 'user' else ('Codex', ui.MINT))
            lines.extend(codex_markdown.render(text, room, ui))
            lines.append(('', ui.DIM))
    except (OSError, sqlite3.Error, ValueError):
        lines.append(('暂时无法读取对话', ui.AMBER))
    if len(lines) == 2:
        lines.append(('暂无可显示的消息', ui.SECONDARY))
    workspace.transcript = key, lines
    return lines


def put_match(put, y, x, text, style, size, query, ui):
    if size <= 0:
        return
    text = safe(text)
    if query and width(text) > size:
        match = re.search(re.escape(query), text, re.I)
        if match and width(text[:match.end()]) > size - 1:
            text = '…' + text[match.start():]
    text = trim(text, size)
    put(y, x, text, style)
    if query:
        highlight(put, y, x, text, query, ui.SELECT_MATCH if style == ui.ACTIVE else ui.MATCH)


def highlight(put, y, x, text, query, color):
    for match in re.finditer(re.escape(query), text, re.I):
        put(y, x + width(text[:match.start()]), match.group(), color)


def state_color(ui, status):
    return {'待确认': ui.AMBER, '执行中': ui.ACCENT, '在线': ui.MINT, '失败': ui.CORAL,
            '已完成': ui.JADE, '已中断': ui.AMBER}.get(status, ui.DIM)


def thumb(display, ui, workspace, name, x, y, start, total, size):
    marker = workspace.scroll_thumb(name, start, total, size)
    if marker:
        offset, fading = marker
        display.put(y + offset, x, '▏', ui.SCROLL_DIM if fading else ui.SCROLL)


def project_column(display, ui, workspace, projects, project, focus, items, first, page, span, hits, query):
    put = display.put
    groups = workspace.groups
    all_paths = [path for _, paths in groups for path in paths]
    names = Counter(workspace.name(p) for p in all_paths)
    counts = Counter(r.cwd for r in items)
    counts[''] = len(items)
    states = {}
    for r in items:
        if r.live and (r.cwd not in states or r.status == '待确认' or
                       (r.status == '执行中' and states[r.cwd] == '在线')):
            states[r.cwd] = r.status
    entries = [('project', '')]
    for label, paths in groups:
        if not paths:
            continue
        entries.append(('group', label))
        if label not in workspace.folded:
            entries.extend(('project', path) for path in paths)
    pos = entries.index(('project', project))
    start = max(0, min(pos - page // 2, len(entries) - page))
    for y, (kind, path) in enumerate(entries[start:start + page], first):
        hits[y, 0] = (kind, path)
        if kind == 'group':
            arrow = '›' if path in workspace.folded else '⌄'
            put(y, 2, arrow + '  ' + path, ui.AMBER if path == '收藏项目' else ui.SECONDARY)
            continue
        name = workspace.name(path)
        if names[name] > 1:
            name = path
        mark = ICONS['pin' if workspace.favorite(path) else 'open' if path == workspace.cwd else 'folder' if path else 'all']
        chosen = path == project
        style = ui.ACTIVE if chosen else ui.TEXT if workspace.hover == ('project', path) else ui.SECONDARY
        count = f'{counts[path]:,}'
        if chosen:
            put(y, 1, ' ' * (span - 2), ui.ACTIVE)
            put(y, 1, '▎', ui.RAIL)
        put(y, 2, mark, style)
        size = span - 11 - len(count)
        put_match(put, y, 5, trim(safe(name or '全部项目'), size, tail=True), style, size, query, ui)
        if path in states:
            tone = state_color(ui, states[path])
            put(y, span - len(count) - 5, '●', ui.SELECTED_DOTS.get(tone, ui.ACTIVE) if chosen else tone)
        put(y, span - 2 - len(count), count, style if chosen else ui.DIM)
    thumb(display, ui, workspace, 'projects', span - 1, first, start, len(entries), page)


def thread_column(display, ui, workspace, visible, index, focus, first, page, left, right,
                  project, view, query, hits, cap, headings):
    put = display.put
    area = right - left
    spacious = workspace.spacious
    project_width = min(20, area // 5) if not project and area >= 72 and not spacious else 0
    title_x = left + (13 if area >= 44 else 5) + project_width
    if headings:
        if not spacious:
            put(first - 1, left + 5, '状态', ui.DIM)
        if project_width:
            put(first - 1, left + 13, '项目', ui.DIM)
        put(first - 1, left + 2 if spacious else title_x, '会话标题', ui.ACCENT if not focus else ui.DIM)
        put(first - 1, right - 10, '通知时间' if view == 6 else '最近更新', ui.DIM)
    entries = []
    previous = None
    for i, r in enumerate(visible):
        if view != 5 and workspace.options.get('dates') == '1' and age_group(r) != previous:
            previous = age_group(r)
            entries.append((None, previous, False))
        if i == index:
            position = len(entries)
        entries.append((i, r, False))
        if spacious:
            entries.append((i, r, True))
    start = max(0, min(position - page // 2, len(entries) - page)) if entries else 0
    if start and entries[start][2]:
        start -= 1
    for y, (idx, r, extra) in enumerate(entries[start:start + page], first):
        if idx is None:
            put(y, left + 2, r + '  ' + '─' * max(0, area - width(r) - 6), ui.DIM)
            continue
        hits[y, 1] = ('thread', idx)
        selected = idx == index and not focus
        status = r.outcome or ('已归档' if r.archived and not r.live else r.notice if view == 5 and r.notice and not r.live else r.status)
        tone = state_color(ui, status)
        if selected:
            put(y, left + 1, ' ' * (area - 2), ui.ACTIVE)
            put(y, left + 1, '▎', ui.RAIL)
        if extra:
            hint = '等待命令确认' if status == '待确认' else r.hint or status
            if r.duration_ms is not None and not r.live and not r.event:
                hint += '  ·  ' + duration(r.duration_ms / 1000)
            if r.started and r.live:
                hint += '  ·  ' + duration(time.time() - r.started)
            info = '  ·  '.join(filter(None, (workspace.name(r.cwd), r.model, hint)))
            put_match(put, y, left + 5, info, ui.ACTIVE if selected else ui.SECONDARY, area - 8, query, ui)
            continue
        mark = '●' if r.notice else ICONS['pin'] if r.pinned else STATUS_MARKS.get(status, ICONS['历史'])
        put(y, left + 2, mark, ui.ACTIVE if selected else ui.AMBER if r.pinned else tone)
        if not spacious and area >= 44:
            put(y, left + 5, status, ui.ACTIVE if selected else tone)
        if project_width:
            put_match(put, y, left + 13, workspace.name(r.cwd), ui.ACTIVE if selected else ui.SECONDARY, project_width - 2, query, ui)
        when = time.strftime('%m-%d %H:%M:%S', time.localtime(r.updated)) if r.event and area >= 60 else relative_time(r.updated)
        title = workspace.search.hits.get(r.id, r.label) if workspace.search else r.label
        x = left + 5 if spacious else title_x
        style = ui.ACTIVE if selected else ui.ACCENT if workspace.hover == ('thread', idx) else ui.TEXT
        put_match(put, y, x, title, style, right - x - width(when) - 4, query, ui)
        put(y, right - width(when) - 2, when, ui.ACTIVE if selected else ui.DIM)
    thumb(display, ui, workspace, 'threads', right - 1, first, start, len(entries), page)
    if not visible:
        label = '正在搜索…' if workspace.search and not workspace.search.done else '没有匹配的会话' if query else '暂无会话'
        if not query and view in (5, 6):
            label = '没有未读通知' if view == 5 else '近 30 天暂无通知'
        for line, text in enumerate((label, 'Esc 清除搜索' if query else f'{cap("n")} 新建会话    {cap("/")} 搜索')):
            if page > line:
                put(first + max(0, page // 2 - 1) + line, left + max(2, (area - width(text)) // 2),
                    text, ui.SECONDARY if line else ui.INK, area - 4)


def account_spans(account, room, mint, gold, ink, muted, rule):
    """Prefer the full email over the provider label in narrow headers."""
    email = safe(account.email).replace('|', '｜')
    badge = ' '.join(filter(None, (account.mode, account.plan)))
    end = '订阅至 ' + account.until if account.until else ''
    if email:
        available = room - width(email) - 5  # icon and middle dot
        if end and account.plan and width(account.plan) + width(end) + 3 <= available:
            available -= width(end) + 3
        if width(badge) > available:
            badge = account.plan
        if not badge or width(badge) > available:
            if width(email) <= room - 2:
                yield '◉ ', mint
                room -= 2
            yield trim(email, room), ink
            return
    tone = muted if account.mode == '账号未知' else mint
    yield '◉ ', tone
    badge = trim(badge, room - 2)
    yield badge, gold if account.plan else tone
    room -= width(badge) + 2
    if email:
        yield ' · ', muted
        yield email, ink
        room -= width(email) + 3
    if end and width(end) + 3 <= room:
        yield ' │ ', rule
        yield end, muted


def quota_windows(owner):
    if owner.mode != 'ChatGPT':
        return ()
    return (data.WEEK, data.FIVE_HOURS) if owner.plan.lower() == 'plus' else (data.WEEK,)


def quota_spans(minutes, quota, room, ui, *, stacked=False):
    weekly = minutes == data.WEEK
    label = ('周剩余' if weekly else '5 小时剩余') if room >= 35 else ('周' if weekly else '5h')
    if stacked and weekly and room >= 35:
        label += ' ' * 4
    valid = quota and quota.reset > time.time()
    pct = f'{quota.remaining:.0f}%' if valid else '—'
    tone = ui.DIM
    if valid:
        tone = (ui.CORAL if quota.remaining <= 10 else ui.AMBER if quota.remaining <= 25
                else ui.JADE if weekly else ui.MINT)
    reset = time.strftime('%m-%d %H:%M', time.localtime(quota.reset)) if valid else '—'
    if stacked:
        # Align the two rows even when only one window has a current sample.
        short = reset[6:] if not weekly and valid else reset[:5]
        options = ('  重置 ' + reset.ljust(11), ' ↻ ' + reset.ljust(11), ' ↻ ' + short.ljust(5))
        suffix = next((s for s in options if width(label + s) + 9 <= room), '')
        cells = room - width(label + suffix) - 6
    else:
        suffix = '  重置 ' + reset if room >= 35 else ' ↻ ' + reset
        if room < 24:
            suffix = ' ↻ ' + (reset[6:] if not weekly and valid else reset[:5])
        if room < 16:
            suffix = ''
        cells = min(16, room - width(label + suffix) - 6)
    yield label + ' ', ui.SECONDARY
    if cells >= 3:
        filled = round(cells * quota.remaining / 100) if valid else 0
        yield '━' * filled, tone
        yield '─' * (cells - filled) + ' ', ui.RULE
    yield pct.rjust(4), tone
    yield suffix, ui.SECONDARY if valid else ui.DIM


def draw_account(put, ui, workspace, x, y, room, w, top):
    owner = workspace.account
    def line(row, col, spans):
        for text, color in spans:
            if text:
                put(row, col, text, color)
                col += width(text)

    line(y, x, account_spans(owner, room, ui.MINT, ui.AMBER, ui.INK, ui.DIM, ui.RULE))
    if owner.mode != 'ChatGPT' or top == 1:
        return
    windows = quota_windows(owner)
    # Align meters with the identity when possible, otherwise use the free header row.
    stacked = top == 4 and w < 80 and len(windows) == 2
    if top == 4 and room >= 42 * len(windows):
        y = 2
    else:
        room = min(w - 4, 52 * len(windows))
        x, y = (w - room) // 2, top - 1 - int(stacked)
    span = room if stacked else (room - 3 * (len(windows) - 1)) // len(windows)
    for i, minutes in enumerate(windows):
        if i and not stacked:
            put(y, x - 2, '│', ui.RULE)
        line(y, x, quota_spans(minutes, workspace.quotas.get(minutes), span, ui))
        if stacked:
            y += 1
        else:
            x += span + 3


def shortcut_positions(pairs, cap, columns, rows):
    labels = [(cap(key), title) for key, title in pairs]
    sizes = [width(key) + width(title) + 3 for key, title in labels]
    # Tighten the gaps only when doing so saves a whole row.
    gaps = len(labels) - 1
    spare = columns - 3 - sum(sizes)
    gap = 1 if gaps <= spare < 2 * gaps else 2
    x, y = 2, 0
    for (label, title), size in zip(labels, sizes):
        if size + 2 >= columns:
            continue
        if x + size >= columns:
            x, y = 2, y + 1
            if y >= rows:
                break
        yield y, x, label, title
        x += size + gap


def draw(display, ui, cap, cwd, projects, project, focus, rows, items, visible, index,
         view, query, message, editing, workspace, copied=''):
    h, w = display.begin()
    put = display.put
    hits = {}
    accent, mint, muted, gold = ui.ACCENT, ui.MINT, ui.DIM, ui.AMBER
    rule, ink, selected = ui.RULE, ui.INK, ui.ACTIVE
    row = visible[index] if visible else None
    directory = (project or cwd) if focus or not row else row.cwd
    online = sum(r.live for r in rows)
    busy = sum(r.status == '执行中' for r in rows)
    waiting = sum(r.status == '待确认' for r in rows)
    unread = sum(bool(r.notice or r.status == '待确认') for r in rows)
    workspace.cwd = cwd
    expanded = (workspace.expanded or workspace.focus_mode) and bool(row)
    left, right = workspace.sizes(w, h)
    workspace.right = right
    side = not expanded and right < w
    full = h >= 14 and w >= 44
    top = 4 if full else 2 if h >= 11 and w >= 38 and workspace.account.mode == 'ChatGPT' else 1
    uid = row.id if row and not focus and re.fullmatch(UUID, row.id) else ''
    detail = 5 if h >= 12 else 2
    bottom = h - detail
    headings = h >= 16 and w >= 44
    first = top + 2 + int(headings)
    page = max(1, bottom - first)
    workspace.spacious = (workspace.options.get('density', 'auto') == 'roomy' or
                           (workspace.options.get('density', 'auto') == 'auto' and h >= 26 and not query))
    workspace.spacious &= page >= 4 and view != 6
    completed = sum(workspace.stat_match(r, '今日完成') for r in rows)
    stats = [('●', '在线', online, ui.STAT_ON), ('▶', '执行中', busy, ui.STAT_BUSY),
             ('◆', '待确认', waiting, ui.STAT_WAIT), ('✓', '今日完成', completed, ui.STAT_DONE)]
    workspace.stat_hits = {}
    workspace.resize_range = range(top + 1, bottom + 1)

    def header(elapsed):
        wide = full and w >= 122
        span = min(9, (w - 17) // 4)
        if full:
            # Drop the logo before clipping the account beside the title.
            show_logo = w >= 80 and w >= len(ui.LOGO[0]) + 42 + width(workspace.account.email)
            title = ui.draw_logo(put, elapsed) + 3 if show_logo else 2
            put(1, title, 'Codex Workspace', ink)
            if w >= 80:
                put(2, title, '项目与会话管理', ui.SECONDARY)
            put(1, title + 16, '│', rule)
            x = title + 18
            span = 7
            end = w - 16 if w >= 80 else w - 2
            if wide:
                needed = 84 if workspace.account.plan.lower() == 'plus' else 42
                identity = sum(width(text) for text, _ in account_spans(
                    workspace.account, w, mint, gold, ink, muted, rule))
                span = min(16, max(10, (w - x - max(needed, identity) - 2) // 4))
                end = w - 4 * span - 2
            draw_account(put, ui, workspace, x, 1, end - x, w, top)
        else:
            room = w - 2 - (4 * span if span >= 5 else 0)
            draw_account(put, ui, workspace, 1, 0, room, w, top)
        if wide:
            for i, (mark, name, count, tone) in enumerate(stats):
                x = w - span * (4 - i)
                if i:
                    for y in (1, 2):
                        put(y, x - 1, '│', ui.RULE)
                put(1, x + 1, f'{mark} {count:02}', tone, span - 2)
                active = workspace.stats_filter == name or workspace.hover == ('stat', name)
                put(2, x + 1, name, accent if active else ui.SECONDARY)
                for y in (1, 2):
                    for col in range(x, x + span - 1):
                        workspace.stat_hits[y, col] = ('stat', name)
        else:
            cols = 2 if full and w >= 80 else 4
            if span >= 5:
                for i, (mark, name, count, tone) in enumerate(stats):
                    x, y = w - span * (cols - i % cols), (1 + i // cols) if cols == 2 else 0
                    put(y, x, f'{mark} {count:02}', tone, span - 1)
                    for col in range(x, x + span - 1):
                        workspace.stat_hits[y, col] = ('stat', name)
        return top

    display.header(header)
    x = 1
    labels = list(VIEWS)
    labels[0] = workspace.stats_filter or labels[0]
    labels[5] += f' {unread}' + (' 静音' if workspace.options.get('mute') == '1' else '')
    indices = range(len(labels)) if w >= 68 else [view]
    for i in indices:
        label = f' {labels[i]} '
        end = x + width(label)
        if end >= w:
            break
        put(top, x, label, selected if i == view else gold if i == 5 and unread else ui.SOFT)
        for col in range(x, end):
            hits[top, col] = ('view', i)
        x = end + 1
    search = workspace.search
    if query or editing:
        if w - x < 16:
            x = 1
            put(top, x, ' ' * (w - 2), 0)
            hits.clear()
        prefix = '全文  ' if editing == 'full' or search else '/  '
        if search and not search.done:
            prefix = f'全文 {search.progress}/{search.total}  '
        count = f'匹配 {len(visible):,}'
        put(top, x, trim(prefix + safe(query) + ('▏' if editing else ''), w - x - width(count) - 4, tail=True), accent)
        put(top, w - width(count) - 2, count, mint)
    else:
        for key, name, kind in (('/', '搜索', 'search'), ('s', '全文', 'full')):
            label = f'{cap(key)} {name}'
            if x + width(label) >= w - 13:
                break
            put(top, x, label, muted)
            for col in range(x, x + width(label)):
                hits[top, col] = (kind, 0)
            x += width(label) + 3
        pos = f'{index + 1 if row else 0} / {len(visible)}'
        if w - len(pos) - 19 > x:
            density = '舒展' if workspace.spacious else '紧凑'
            put(top, w - len(pos) - 14, cap('b') + ' ' + density, ui.SECONDARY)
            for col in range(w - len(pos) - 14, w - len(pos) - 5):
                hits[top, col] = ('density', 0)
        if w - len(pos) - 2 > x:
            put(top, w - len(pos) - 2, pos, ui.SOFT)
    put(top + 1, 1, '─' * (w - 2), rule)
    if detail >= 4:
        put(bottom, 1, '─' * (w - 2), rule)
    for col in (left, right):
        if not 0 < col < w:
            continue
        put(top + 1, col, '┬', rule)
        for y in range(top + 2, bottom):
            put(y, col, '│', rule)
        if detail >= 4:
            put(bottom, col, '┴', rule)
    if not expanded and (left or focus):
        span = left or w
        if headings:
            count = sum(len(paths) for _, paths in workspace.groups)
            put(first - 1, 2, f'项目  {count:,}', accent if focus else muted)
            put(first - 1, span - 6, '会话', muted)
        project_column(display, ui, workspace, projects, project, focus, items, first, page, span, hits, query)
    if not expanded and (left or not focus):
        thread_column(display, ui, workspace, visible, index, focus, first, page, left, right,
                      project, view, query, hits, cap, headings)
    if side or expanded:
        span = w - right - 4
        y = top + 2
        title = '专注阅读' if workspace.focus_mode else '通知详情' if view == 6 else '会话详情'
        put(y, right + 2, title, accent)
        if row and span >= 28:
            status = row.outcome or row.status
            put(y, w - 12, STATUS_MARKS.get(status, '·') + ' ' + status, state_color(ui, status))
        workspace.scroll_limit = 0
        if row:
            room = max(1, bottom - y - 1)
            lines = (conversation(ui, row, workspace, span) if workspace.focus_mode else
                     list(detail_lines(ui, row, workspace, span, compact=side and room < 10)))
            workspace.scroll_limit = max(0, len(lines) - room)
            workspace.offset = min(workspace.offset, workspace.scroll_limit)
            for pos, (text, tone) in enumerate(lines[workspace.offset:workspace.offset + room], y + 1):
                if isinstance(tone, list):
                    x = right + 2
                    for part, color in tone:
                        if part:
                            put(pos, x, part, color, w - 2 - x)
                            x += width(part)
                    if query:
                        highlight(put, pos, right + 2, text, query, ui.MATCH)
                elif isinstance(tone, tuple):
                    color, filled = tone
                    put(pos, right + 2, text[:filled], color)
                    put(pos, right + 2 + filled, text[filled:], rule)
                elif query and tone == ui.TEXT:
                    put_match(put, pos, right + 2, text, tone, span, query, ui)
                else:
                    put(pos, right + 2, text, tone, span)
            thumb(display, ui, workspace, 'detail', w - 2, y + 1, workspace.offset, len(lines), room)
        else:
            put(y + 2, right + 2, '选择会话查看对话和用量', muted, span)
    if detail >= 4:
        target = row.location + '   ' if row and not focus and not uid else ''
        path_hover = workspace.hover and workspace.hover[0] == 'project' and workspace.hover[1]
        if path_hover:
            target = ''
        path_label = safe(path_hover or directory)
        if path_hover and width(path_label) > w - 7:
            parts = list(wrap(path_label, max(1, w - 7)))[-bottom:]
            for offset, part in enumerate(reversed(parts)):
                put(bottom + 1 - offset, 1, ' ' * (w - 2), ui.ACTIVE)
                put(bottom + 1 - offset, 2, part, ui.ACTIVE)
        else:
            put(bottom + 1, 2, target + ICONS['open'] + '  ' + trim(path_label, w - 7 - len(target), tail=True), mint)
        meta_x = 2
        if uid:
            meta_x = draw_id(put, hits, bottom + 2, w, uid, mint if copied == uid or workspace.hover == ('copy', uid) else muted, copied == uid, workspace.hover == ('copy', uid)) + 3
        if row and not focus:
            branch = ICONS['branch'] + '  ' + safe(row.branch) if row.branch else ''
            meta = [row.location if uid else '', safe(row.model), branch, row.notice]
            put(bottom + 2, meta_x, '   ·   '.join(filter(None, meta)), muted)
        else:
            put(bottom + 2, 2, f'{len(visible)} 个会话   ·   {sum(r.live for r in visible)} 个在线', muted)
    action = '进入' if focus else '跳转' if row and row.target else '详情' if row and row.background else '恢复'
    tips = [('Enter', action), ('n', '新建'), ('/', '搜索'), ('Tab', '视图'),
            ('d', '详情'), ('z', '专注'), ('b', '布局'), ('s', '全文'), ('f', '分叉'), ('i', '通知'), ('F9', '菜单'), ('Space', '项目栏')]
    more = [('q', '退出'), ('p', '置顶'), ('r', '改名'), ('a', '归档/还原'), ('v', '收藏'), ('g', '日期分组'), ('o', '项目排序')]
    if focus:
        more = [('q', '退出'), ('v', '收藏项目'), ('r', '项目别名'), ('o', '项目排序'), ('c', '折叠分组'), ('Right', '会话')]
    if view in (5, 6):
        more = [('q', '退出'), ('H', '通知历史' if view == 5 else '返回通知'), ('R', '标为已读'), ('u', '全部已读'), ('m', '恢复提醒' if workspace.options.get('mute') == '1' else '静音')]
    if expanded:
        tips = [('z' if workspace.focus_mode else 'd', '返回列表'), ('Up', '上滚'), ('Down', '下滚'), ('f', '分叉'), ('Enter', action)]
    if (focus and project) or (not focus and row and not row.live and re.fullmatch(UUID, row.id)):
        more.insert(1, ('x', '删除项目' if focus else '删除会话'))
    if workspace.trash:
        more.insert(1, ('T', '回收站'))
    reserved = editing or message or (detail == 2 and uid)
    for dy, x, key, title in shortcut_positions(tips + more, cap, w, 1 if reserved else 2):
        put(h - 2 + dy, x, ' ' + key + ' ', accent)
        put(h - 2 + dy, x + width(key) + 3, title, ui.SECONDARY)
    if editing or message:
        put(h - 1, 2, safe(message) if not editing else 'Enter 确认   Esc 取消', gold if not editing else mint)
    elif detail == 2 and uid:
        hover = workspace.hover == ('copy', uid)
        draw_id(put, hits, h - 1, w, uid, mint if copied == uid or hover else muted, copied == uid, hover)
    if workspace.spacious and not focus and not expanded:
        page //= 2
    return page, directory, left, hits


def rename(display, ui):
    value = ''
    while True:
        h, w = display.size
        if display.rgb:
            # Display.read keeps the old frame for row-level comparison.
            display.frame = display.frame[:-1] + [[]]
        display.put(h - 1, 1, ' ' * (w - 2), ui.ACTIVE)
        display.put(h - 1, 2, trim('本地别名（留空恢复） › ' + safe(value) + '▏', w - 4, tail=True), ui.ACTIVE)
        key = display.read()
        if key in ('\x1b', curses.KEY_RESIZE):
            return None
        if key in ('\n', '\r', curses.KEY_ENTER):
            return value.strip()
        if key in (curses.KEY_BACKSPACE, '\x7f', '\b'):
            value = value[:-1]
        elif isinstance(key, str) and key.isprintable() and len(value) < 100:
            value += key


def actions_for(row, project, focus, workspace):
    items = []
    if focus:
        if project:
            items.extend([('进入项目', 'Right'), ('新建会话', 'n'),
                          ('取消收藏' if workspace.favorite(project) else '收藏项目', 'v'),
                          ('项目别名', 'r'), ('复制项目路径', 'path'), ('打开项目终端', 'terminal')])
        items.append(('项目排序', 'o'))
        if project:
            items.append(('删除项目', 'x'))
    elif row:
        identified = bool(re.fullmatch(UUID, row.id))
        if row.target or not row.background:
            items.append(('跳转窗格' if row.target else '恢复会话', 'Enter'))
        items.append(('查看详情', 'd'))
        if row.notice:
            items.append(('标为已读', 'R'))
        if identified:
            items.extend([('分叉会话', 'f'), ('取消置顶' if row.pinned else '置顶会话', 'p'),
                          ('本地改名', 'r'), ('复制会话 ID', 'copy-id'), ('复制恢复命令', 'command')])
        items.extend([('复制项目路径', 'path'), ('打开项目终端', 'terminal')])
        if identified and not row.live:
            items.append(('还原会话' if row.archived else '本地归档', 'a'))
            items.append(('删除会话', 'x'))
    else:
        items.append(('新建会话', 'n'))
    items.extend([('通知中心', 'i'), ('通知历史', 'H')])
    if workspace.trash:
        items.append(('回收站', 'T'))
    return items


def deletion_target(rows, row, project, focus):
    if focus:
        if not project or not os.path.isabs(project):
            raise ValueError('请先选择具体项目')
        targets = [r for r in rows if r.cwd == project]
        batch = project
    else:
        if not row or not re.fullmatch(UUID, row.id):
            raise ValueError('请选择已识别的会话')
        targets = [row]
        batch = row.id
    if any(r.live for r in targets):
        raise ValueError('项目有在线会话，请先结束任务' if focus else '在线会话不能删除')
    if any(not re.fullmatch(UUID, r.id) for r in targets):
        raise ValueError('项目中有未识别的会话')
    return batch, [r.id for r in targets]


def confirm_deletion(display, ui, rows, row, project, focus):
    batch, uids = deletion_target(rows, row, project, focus)
    title = '删除项目' if focus else '删除会话'
    target = project if focus else row.label
    scope = f'该目录下全部 {len(uids)} 个会话（含归档）' if focus else f'{row.cwd}  ·  {row.id[:8]}'
    h, w = display.size
    cols = min(w - 2, 76)
    details = list(wrap(target, cols - 4)) + list(wrap(scope, cols - 4))
    details += list(wrap('移入面板回收站，保留项目文件和 Codex 原始记录', cols - 4))
    if cols < 16 or len(details) + 4 > h:
        raise ValueError('请放大面板后确认删除')
    choice = context_menu(display, ui, lambda _: '', [('取消', 'cancel'), ('移入回收站', 'delete')],
                          (w - cols) // 2, (h - len(details) - 4) // 2,
                          title=title, details=details, width_limit=cols)
    if choice != 'delete':
        return False
    if data.locked_writers(HOME, uids):
        raise ValueError('会话正在使用，请稍后再试')
    data.move_to_trash(HOME, STATE, batch, uids)
    return True


def restore_menu(display, ui, trash, records, prefs):
    titles = {r.id: prefs.get(r.id, ('',))[0] or r.label for r in records}
    items = []
    for batch, count in Counter(trash.values()).items():
        if os.path.isabs(batch):
            label = f'项目  {count - 1} 个会话  {batch}'
        else:
            label = f'会话  {batch[:8]}  {titles.get(batch, batch)}'
        items.append((safe(label), batch))
    if not items:
        raise ValueError('回收站为空')
    h, w = display.size
    return context_menu(display, ui, lambda _: '', items, max(0, (w - 76) // 2),
                        max(0, (h - len(items) - 2) // 2), title='回收站 · 选择还原', width_limit=76)


def context_menu(display, ui, cap, items, x, y, *, title='操作', details=(), width_limit=30):
    h, w = display.size
    if h < 5 or w < 18:
        return None
    cols, page = min(w - 2, width_limit), min(h - 2 - len(details), len(items))
    x = max(0, min(x, w - cols - 1))
    y = max(0, min(y, h - page - len(details) - 2)) + len(details)
    index = 0
    original = display.frame if display.rgb else None
    while True:
        if display.rgb:
            display.frame = [runs.copy() for runs in original]
        start = max(0, min(index - page + 1, len(items) - page))
        head = trim('╭─ ' + title + ' ', cols - 1)
        display.put(y - len(details), x, head + '─' * (cols - width(head) - 1) + '╮', ui.ACCENT)
        for pos, text in enumerate(details, y - len(details) + 1):
            display.put(pos, x, '│ ' + text + ' ' * (cols - 3 - width(text)) + '│', ui.AMBER)
        for i, (label, key) in enumerate(items[start:start + page]):
            role = ui.ACTIVE if i + start == index else ui.INK
            hint = cap(key) if key not in ('copy-id', 'path', 'command', 'terminal') else ''
            hint = trim(hint, cols - 8)
            label = trim(label, cols - 6 - width(hint))
            gap = ' ' * (cols - 4 - width(label) - width(hint))
            display.put(y + i + 1, x, '│', ui.ACCENT)
            display.put(y + i + 1, x + 1, ' ' + label + gap + hint + ' ', role)
            display.put(y + i + 1, x + cols - 1, '│', ui.ACCENT)
        display.put(y + page + 1, x, '╰' + '─' * (cols - 2) + '╯', ui.ACCENT)
        key = display.read()
        if key in ('\x1b', 'q', curses.KEY_RESIZE):
            return None
        if key == curses.KEY_MOUSE:
            try:
                _, mx, my, _, buttons = curses.getmouse()
            except curses.error:
                continue
            if buttons & curses.BUTTON1_PRESSED:
                if x < mx < x + cols - 1 and y < my <= y + page:
                    return items[start + my - y - 1][1]
                return None
            if buttons & curses.BUTTON3_PRESSED:
                return None
            if buttons & (curses.REPORT_MOUSE_POSITION | curses.BUTTON1_RELEASED):
                if x < mx < x + cols - 1 and y < my <= y + page:
                    index = start + my - y - 1
                continue
            key = curses.KEY_UP if buttons & curses.BUTTON4_PRESSED else curses.KEY_DOWN
        if key in ('\n', '\r', curses.KEY_ENTER):
            return items[index][1]
        if key in ('j', curses.KEY_DOWN, '\t'):
            index = (index + 1) % len(items)
        elif key in ('k', curses.KEY_UP, curses.KEY_BTAB):
            index = (index - 1) % len(items)


def dashboard(win, client, session, initial='all'):
    import shortcuts
    try:
        settings = shortcuts.load()
    except (OSError, ValueError):
        settings = {}

    def cap(key):
        return shortcuts.label(settings.get('codex:' + key, key))

    curses.curs_set(0)
    curses.set_escdelay(35)
    ui = shortcuts.load_ui()
    display = ui.Display(win)
    display.motion &= not bool(os.getenv('KAEL_REDUCED_MOTION'))
    # Show the finished wordmark immediately, retaining Kael's light sweep.
    display.started -= ui.BURN_SECONDS
    curses.mouseinterval(0)  # Handle press timing ourselves, without curses click coalescing.
    curses.mousemask(curses.BUTTON1_PRESSED | curses.BUTTON1_RELEASED | curses.REPORT_MOUSE_POSITION |
                     curses.BUTTON3_PRESSED | curses.BUTTON4_PRESSED | getattr(curses, 'BUTTON5_PRESSED', 0))
    sys.stdout.write('\x1b[?1003h')
    sys.stdout.flush()
    try:
        run_workspace(display, ui, cap, shortcuts, settings, client, session, initial)
    finally:
        sys.stdout.write('\x1b[?1003l')
        sys.stdout.flush()


def run_workspace(display, ui, cap, shortcuts, settings, client, session, initial):
    editing = ''
    original = None
    last_click = None
    cwd = os.getcwd()
    project, focus, index, chosen = '', False, 0, ''
    view, query, message = {'inbox': 5, 'history': 6}.get(initial, 0), '', ''
    workspace = Workspace()
    records, prefs, rows, results = [], {}, [], {}
    copied, copy_until = '', 0
    refresh = reload_at = events_at = 0
    while True:
        now = time.monotonic()
        if copied and now >= copy_until:
            copied = ''
            if message == '已复制会话 ID':
                message = ''
        if now >= refresh:
            refresh = now + 1
            owner = data.account(HOME)
            if owner != workspace.account:
                workspace.account = owner
                workspace.quotas = {}
                reload_at = 0
            if now >= reload_at:
                reload_at = now + 5
                try:
                    records = history(HOME, True)
                    workspace.quotas = data.quotas(HOME, records, owner)
                    prefs = preferences()
                    workspace.projects = data.projects(STATE)
                    workspace.options = data.settings(STATE)
                    workspace.today = date.today()
                    workspace.visits = data.visits(STATE)
                    summaries = data.summaries(HOME)
                    results = {uid: item[0] for uid, item in summaries.items()}
                    for record in records:
                        if record.id in summaries:
                            _, record.duration_ms, record.completed = summaries[record.id]
                except (OSError, sqlite3.Error) as exc:
                    message = f'索引不可用 · {exc}'
            try:
                try:
                    tasks = data.poll(HOME, STATE)
                except (OSError, sqlite3.Error):
                    tasks = data.Activity(trash=workspace.trash)
                workspace.trash = tasks.trash
                rows = snapshot(records, prefs, tasks, results)
                try:
                    hints = data.live_hints(HOME, tasks.turns)
                    for item in rows:
                        if item.status == '执行中':
                            item.hint = hints.get(item.id, '')
                except (sqlite3.Error, OSError):
                    pass
            except (OSError, ValueError, subprocess.SubprocessError):
                message = '无法连接当前 tmux 服务'
        if view == 6 and (now >= events_at or not workspace.events):
            try:
                workspace.events = data.notice_history(HOME, STATE)
                events_at = now + 1
            except (sqlite3.Error, OSError) as exc:
                message = str(exc)
        items = workspace.filter(rows, view, query)
        projects = workspace.folders(items, cwd)
        if workspace.search and workspace.search.error:
            message = workspace.search.error
        if project not in projects:
            project = ''
        pi = projects.index(project)
        visible = [r for r in items if not project or r.cwd == project]
        index = next((i for i, r in enumerate(visible) if r.identity == chosen),
                     max(0, min(index, len(visible) - 1)))
        row = visible[index] if visible else None
        chosen = row.identity if row else ''
        if not row:
            workspace.expanded = workspace.focus_mode = False
        page, directory, left, hits = draw(display, ui, cap, cwd, projects, project, focus, rows,
                                           items, visible, index, view, query, message, editing, workspace,
                                           copied if now < copy_until else '')
        deadline = min(refresh, time.monotonic() + .15) if workspace.search and not workspace.search.done else refresh
        if copied:
            deadline = min(deadline, copy_until)
        for stamp_time in workspace.scroll_at.values():
            for delay in (.85, 1.25):
                if now < stamp_time + delay:
                    deadline = min(deadline, stamp_time + delay)
        mouse_event = None
        while True:
            animate = display.motion and display.header_rows > 1
            key = display.read(50 if animate else max(1, int((deadline - time.monotonic()) * 1000)))
            if key == curses.KEY_MOUSE:
                try:
                    mouse_event = curses.getmouse()
                except curses.error:
                    key = None
                else:
                    _, mx, my, _, flags = mouse_event
                    if flags & curses.REPORT_MOUSE_POSITION and not workspace.drag:
                        copy_id = hits.get(('copy', my, mx))
                        col = int(mx >= left) if left else int(not focus)
                        hover = hits.get((my, mx if my == display.header_rows else col))
                        if mx >= workspace.right and my != display.header_rows:
                            hover = None
                        if copy_id:
                            hover = ('copy', copy_id)
                        hover = workspace.stat_hits.get((my, mx), hover)
                        if workspace.hover == hover and time.monotonic() < deadline:
                            continue
                        workspace.hover = hover
                        key = None
                        break
            if key is not None or time.monotonic() >= deadline:
                break
            display.redraw_top(display.header_rows)
            display.header(display.draw)
        if key is None or key == curses.KEY_RESIZE:
            if key == curses.KEY_RESIZE:
                workspace.drag, workspace.hover = '', None
            continue
        if key != curses.KEY_MOUSE:
            workspace.drag, workspace.hover = '', None
        if editing and key != curses.KEY_MOUSE:
            if key == '\x1b':
                query, project, chosen, index, focus, workspace.search = original
                editing = ''
                continue
            elif key in ('\n', '\r', curses.KEY_ENTER):
                query = query.strip()
                if original[-1]:
                    original[-1].stop.set()
                if editing == 'full' and query:
                    workspace.search = data.Search(HOME, rows, query)
                editing = ''
            elif key in (curses.KEY_BACKSPACE, '\x7f', '\b'):
                query = query[:-1]
            elif isinstance(key, str) and key.isprintable() and len(query) < 100:
                query += key
            chosen, index = '', 0
            continue
        menu_at = None
        if key == curses.KEY_MOUSE:
            _, x, y, _, buttons = mouse_event
            uid = hits.get(('copy', y, x))
            stat = workspace.stat_hits.get((y, x))
            column = int(x >= left) if left else int(not focus)
            hit = hits.get((y, x if y == display.header_rows else column))
            if x >= workspace.right and y != display.header_rows:
                hit = None
            if workspace.drag:
                if buttons & (curses.REPORT_MOUSE_POSITION | curses.BUTTON1_PRESSED | curses.BUTTON1_RELEASED):
                    workspace.split[workspace.drag] = min(.95, max(.05, x / display.size[1]))
                if buttons & curses.BUTTON1_RELEASED:
                    workspace.drag = ''
                continue
            if buttons & curses.BUTTON1_RELEASED:
                continue
            if not editing and buttons & curses.BUTTON1_PRESSED:
                if y in workspace.resize_range and x in (left, workspace.right) and 0 < x < display.size[1]:
                    workspace.drag = 'left' if x == left else 'right'
                    last_click = None
                    continue
                if stat:
                    workspace.stats_filter = '' if workspace.stats_filter == stat[1] else stat[1]
                    view, project, focus, chosen, index, query = 0, '', False, '', 0, ''
                    workspace.expanded = workspace.focus_mode = False
                    if workspace.search:
                        workspace.search.stop.set()
                        workspace.search = None
                    continue
                if hit and hit[0] == 'group':
                    workspace.folded.symmetric_difference_update([hit[1]])
                    continue
                if hit and hit[0] == 'density':
                    try:
                        workspace.set_density()
                    except (OSError, sqlite3.Error) as exc:
                        message = str(exc)
                    continue
            if uid and buttons & curses.BUTTON1_PRESSED:
                last_click = None
                try:
                    tmux('set-buffer', '-w', '-t', client, uid)
                    copied, copy_until = uid, time.monotonic() + 1.2
                    message = '已复制会话 ID'
                except (ValueError, OSError, subprocess.SubprocessError) as exc:
                    copied = ''
                    message = f'复制失败 · {exc}'
                continue
            if editing:
                continue
            if buttons & curses.BUTTON3_PRESSED:
                last_click = None
                if x < workspace.right:
                    column = int(x >= left) if left else int(not focus)
                    hit = hits.get((y, column))
                    if hit and hit[0] == 'project':
                        project, focus, directory, chosen, index = hit[1], True, hit[1] or cwd, '', 0
                    elif hit and hit[0] == 'thread':
                        index, focus = hit[1], False
                        row = visible[index]
                        chosen, directory = row.identity, row.cwd
                elif row:
                    focus, directory = False, row.cwd
                menu_at = x, y
            elif x >= workspace.right and display.header_rows + 2 <= y < display.size[0] - 5:
                if buttons & curses.BUTTON1_PRESSED:
                    if y == display.header_rows + 2 and row:
                        workspace.expanded = not workspace.expanded and not workspace.focus_mode
                        workspace.focus_mode = False
                        focus = False
                else:
                    step = -3 if buttons & curses.BUTTON4_PRESSED else 3
                    workspace.offset = max(0, min(workspace.scroll_limit, workspace.offset + step))
                continue
            elif buttons & curses.BUTTON1_PRESSED:
                column = int(x >= left) if left else int(not focus)
                hit = hits.get((y, x if y == display.header_rows else column))
                if not hit:
                    continue
                kind, value = hit
                if kind in ('search', 'full'):
                    workspace.focus_mode = False
                    original = query, project, chosen, index, focus, workspace.search
                    workspace.search = None
                    workspace.expanded = False
                    editing, project, chosen, index, focus = kind, '', '', 0, False
                    continue
                if kind == 'view':
                    workspace.stats_filter = ''
                    workspace.expanded = workspace.focus_mode = False
                    view, focus, project, index, chosen = value, False, '', 0, ''
                    continue
                if kind == 'project':
                    workspace.visit(value)
                    project, focus, index, chosen = value, False, 0, ''
                    continue
                index, focus, chosen = value, False, visible[value].identity
                now = time.monotonic()
                if not last_click or last_click[0] != chosen or now - last_click[1] > .4:
                    last_click = chosen, now
                    continue
                row, directory, key = visible[value], visible[value].cwd, '\n'
            else:
                if not buttons & (curses.BUTTON4_PRESSED | getattr(curses, 'BUTTON5_PRESSED', 0)):
                    continue
                if left:
                    focus = x < left
                key = curses.KEY_UP if buttons & curses.BUTTON4_PRESSED else curses.KEY_DOWN
        else:
            key = shortcuts.kael_key(key, settings, 'codex')
        message = ''
        if key == curses.KEY_F9:
            menu_at = left + 3 if not focus else 2, display.header_rows + 2
        if menu_at:
            action = context_menu(display, ui, cap, actions_for(row, project, focus, workspace), *menu_at)
            if not action:
                continue
            if action in ('copy-id', 'path', 'command', 'terminal'):
                try:
                    if action == 'terminal':
                        if not os.path.isdir(directory):
                            raise ValueError('项目目录不可用')
                        tmux('new-window', '-t', session + ':', '-c', directory.replace('#', '##'))
                        return
                    value = directory if action == 'path' else row.id
                    if action == 'command':
                        value = shlex.join(['codex', '-C', directory, 'resume', row.id])
                    tmux('set-buffer', '-w', '-t', client, value)
                    if action == 'copy-id':
                        copied, copy_until = row.id, time.monotonic() + 1.2
                    message = {'path': '已复制项目路径', 'copy-id': '已复制会话 ID', 'command': '已复制恢复命令'}[action]
                except (ValueError, OSError, subprocess.SubprocessError) as exc:
                    message = str(exc)
                continue
            key = {'Enter': '\n', 'Right': curses.KEY_RIGHT}.get(action, action)
        if key in ('x', curses.KEY_DC, 'T'):
            try:
                if key == 'T':
                    batch = restore_menu(display, ui, workspace.trash, records, prefs)
                    if not batch:
                        continue
                    data.restore_trash(HOME, STATE, batch)
                    message = '已还原项目' if os.path.isabs(batch) else '已还原会话'
                else:
                    if not confirm_deletion(display, ui, rows, row, project, focus):
                        continue
                    message = '已移入回收站  ·  ' + cap('T') + ' 还原'
                refresh = reload_at = events_at = 0
                workspace.expanded = workspace.focus_mode = False
                workspace.offset, workspace.transcript = 0, None
                last_click, chosen = None, ''
                if focus or key == 'T':
                    project, index = '', 0
            except (ValueError, OSError, sqlite3.Error) as exc:
                message = str(exc)
            continue
        if (workspace.expanded or workspace.focus_mode) and key == '\x1b':
            workspace.expanded = workspace.focus_mode = False
            workspace.offset = 0
            continue
        if workspace.stats_filter and key == '\x1b' and not query:
            workspace.stats_filter = ''
            continue
        if key == 'q' or (key == '\x1b' and not query):
            return
        if key in (curses.KEY_LEFT, 'h'):
            workspace.collapsed = workspace.expanded = workspace.focus_mode = False
            focus = True
        elif key in (curses.KEY_RIGHT, 'l') or (focus and key in ('\n', '\r')):
            if focus:
                workspace.visit(project)
            focus = False
        elif key in (curses.KEY_DOWN, 'j', curses.KEY_UP, 'k', curses.KEY_NPAGE, curses.KEY_PPAGE):
            step = page if key in (curses.KEY_NPAGE, curses.KEY_PPAGE) else 1
            if key in (curses.KEY_UP, 'k', curses.KEY_PPAGE):
                step = -step
            if workspace.expanded or workspace.focus_mode:
                workspace.offset = max(0, min(workspace.scroll_limit, workspace.offset + step))
                continue
            if focus:
                project = projects[max(0, min(pi + step, len(projects) - 1))]
                index = 0
            else:
                index += step
            chosen = ''
        elif key in ('/', 's', '\x1b', '\t', 'i', 'H'):
            workspace.expanded = workspace.focus_mode = False
            if key in ('\t', 'i', 'H'):
                workspace.stats_filter = ''
            if key == '\t':
                view = (view + 1) % len(VIEWS)
            elif key in ('i', 'H'):
                if key == 'H':
                    view = 5 if view == 6 else 6
                else:
                    view = 0 if view == 5 else 5
                query = ''
                if workspace.search:
                    workspace.search.stop.set()
                    workspace.search = None
            else:
                editing = {'/': 'search', 's': 'full'}.get(key, '')
                original = query, project, chosen, index, focus, workspace.search
                if not editing and workspace.search:
                    workspace.search.stop.set()
                workspace.search = None
                query = ''
            project, chosen, index, focus = '', '', 0, False
        elif key in ('z', 'd') and row:
            workspace.focus_mode = key == 'z' and not workspace.focus_mode
            workspace.expanded = key == 'd' and not workspace.expanded
            workspace.offset, focus = 0, False
        elif key == 'b':
            try:
                workspace.set_density()
            except (OSError, sqlite3.Error) as exc:
                message = str(exc)
        elif key == 'c':
            group = next((name for name, paths in workspace.groups if project in paths), None)
            if group:
                workspace.folded.symmetric_difference_update([group])
            elif workspace.folded:
                workspace.folded.clear()
            else:
                workspace.folded.update(name for name, paths in workspace.groups if paths)
        elif key == ' ':
            workspace.collapsed = not workspace.collapsed
            focus = False
        elif key == 'R' and row and row.notice and not focus:
            try:
                data.mark_read(HOME, STATE, row.id, row.event or None)
                events_at = refresh = 0
                message = '已标为已读'
            except (OSError, sqlite3.Error) as exc:
                message = str(exc)
        elif key in ('o', 'g', 'm', 'u'):
            try:
                if key == 'u':
                    data.mark_read(HOME, STATE)
                    refresh = events_at = 0
                    message = '通知已读，待确认事项仍会显示'
                else:
                    setting = {'o': 'alpha', 'g': 'dates', 'm': 'mute'}[key]
                    workspace.toggle(setting)
                    enabled = workspace.options[setting] == '1'
                    message = {'o': '项目按名称排序' if enabled else '项目按会话顺序排列',
                               'g': '已按日期分组' if enabled else '已取消日期分组',
                               'm': '结果提醒已静音' if enabled else '结果提醒已打开'}[key]
            except (OSError, sqlite3.Error) as exc:
                message = str(exc)
        elif focus and key in ('v', 'p', 'r'):
            if not project:
                message = '请先选择具体项目'
                continue
            alias, pinned = workspace.projects.get(project, ('', False))
            if key == 'r':
                alias = rename(display, ui)
                if alias is None:
                    continue
            else:
                pinned = not pinned
            try:
                workspace.projects = data.projects(STATE, (project, alias, pinned))
            except (OSError, sqlite3.Error) as exc:
                message = str(exc)
        elif key in ('n', 'f', '\n', '\r', curses.KEY_ENTER) and (row or key == 'n'):
            if key in ('\n', '\r', curses.KEY_ENTER) and row and row.background:
                workspace.expanded = not workspace.expanded
                workspace.offset = 0
                continue
            if key == 'f' and focus:
                message = '请先选择需要分叉的会话'
                continue
            try:
                open_thread(None if key == 'n' else row, directory, client, session, fork=key == 'f')
                workspace.visit(directory)
                if row and row.notice and key != 'n':
                    try:
                        data.mark_read(HOME, STATE, row.id, row.event or None)
                    except (OSError, sqlite3.Error):
                        pass
                return
            except (ValueError, OSError, subprocess.SubprocessError) as exc:
                message = str(exc)
        elif key in ('p', 'v', 'r', 'a') and row and not focus:
            if row.id.startswith('%') or (row.live and key == 'a'):
                message = '仅可整理已识别的会话，在线会话不能归档'
                continue
            change = replace(row)
            if key == 'r':
                name = rename(display, ui)
                if name is None:
                    continue
                change.alias = name
            elif key in ('p', 'v'):
                change.pinned = not row.pinned
            else:
                change.archived = not row.archived
            try:
                prefs = preferences(change)
                refresh = 0
            except (OSError, sqlite3.Error) as exc:
                message = str(exc)


class PreviewPalette:
    MINT, JADE, AMBER, CORAL = '#85e6bd', '#43d6a0', '#e4bd76', '#ff746c'
    DIM = SECONDARY = '#a5bb8b'
    RULE = '#48533e'


def preview(rows, columns, height, account=None, quotas=None):
    room = max(16, min(60, columns - 6))
    limit = max(3, min(14, height - 3))
    active = [r for r in rows if r.live]
    active.sort(key=lambda r: {'待确认': 0, '执行中': 1}.get(r.status, 2))
    recent = sorted((r for r in rows if r.completed and not r.archived), key=lambda r: -r.completed)
    busy = sum(r.status == '执行中' for r in active)
    waiting = sum(r.status == '待确认' for r in active)
    ui = PreviewPalette
    green, mint, muted, gold = '#b1e969', ui.MINT, ui.DIM, ui.AMBER
    ink, rule, jade = '#dce5d3', ui.RULE, ui.JADE

    def cell(value, size, colour, bold=False):
        label = trim(value, size)
        return paint(label + ' ' * (size - width(label)), colour, bold)

    def literal(value):
        return safe(value).replace('|', '｜')

    def heading(title):
        return paint(title + ' ', muted) + paint('─' * (room - width(title) - 1), rule)

    if room >= 36:
        third = room // 3
        lines = [cell(f'● 在线 {len(active)}', third, mint, True) +
                 cell(f'▶ 执行中 {busy}', third, green if busy else muted, bool(busy)) +
                 cell(f'◆ 待确认 {waiting}', room - 2 * third, gold if waiting else muted, bool(waiting))]
    else:
        lines = [cell(f'● {len(active)}  ▶ {busy}  ◆ {waiting}', room, mint)]
    if account and limit >= 4:
        lines.insert(0, ''.join(paint(label, tone, tone in (mint, gold))
                                for label, tone in account_spans(account, room, mint, gold, ink, muted, rule)))
        # Keep the counters, one task (especially approvals) and footer visible.
        windows = quota_windows(account)[:max(0, limit - 4)]
        for index, minutes in enumerate(windows, 1):
            spans = quota_spans(minutes, (quotas or {}).get(minutes), room, ui, stacked=True)
            lines.insert(index, ''.join(paint(text, tone, tone in (jade, mint, gold, ui.CORAL))
                                        for text, tone in spans if text))
    notices = [r for r in rows if r.notice and not r.archived]
    if notices and limit >= 6 and len(lines) <= limit - 3:
        done = sum(r.notice == '已完成' for r in notices)
        lines.append(cell(f'未读  ✓ {done} 完成   ! {len(notices) - done} 失败或中断', room, gold))
    if active and limit >= 5 and len(lines) <= limit - 3:
        lines.append(heading('在线任务'))
    # Reserve the footer, one line per visible job and a recent result.
    budget = limit - len(lines) - 1
    if recent and budget >= 5:
        budget -= 2
    count = min(len(active), max(1, budget - int(len(active) > budget)))
    extra = budget - count - int(count < len(active))
    for row in active[:count]:
        colour = gold if row.status == '待确认' else green if row.status == '执行中' else mint
        name = literal(Path(row.cwd).name or '/')
        title = literal(row.label)
        elapsed = duration(time.time() - row.started) if row.started and room >= 24 else ''
        if elapsed.startswith('00:'):
            elapsed = elapsed[3:]
        prefix = status_label(row.status) + '  '
        detail = extra > 0 and (row.started or row.rollout or row.location)
        size = room - width(prefix) - len(elapsed)
        lines.append(paint(prefix, colour, True) + cell(name if detail else name + ' · ' + title, size, ink)
                     + paint(elapsed, muted))
        if detail:
            lines.append(cell('   ' + title, room, muted))
            extra -= 1
        if extra > 0 and room >= 30 and row.rollout and row.status != '待确认':
            info = data.usage(HOME, row)
            if info.get('size'):
                ratio = min(1, max(0, info['used'] / info['size']))
                length = room - 20
                bar = '╺' + '━' * (length - 2) + '╸'
                at = round(length * ratio)
                tone = '#ff746c' if ratio >= .95 else gold if ratio >= .8 else jade
                lines.append(paint('   上下文  ', muted) + paint(bar[:at], tone) +
                             paint(bar[at:], rule) + paint(f'  {ratio * 100:5.1f}%', tone))
                extra -= 1
    if count < len(active) and len(lines) < limit - 1:
        lines.append(cell(f'  另有 {len(active) - count} 个在线任务', room, muted))
    if recent and len(lines) <= limit - 3:
        lines.append(heading('最近完成'))
        for row in recent[:min(3, limit - len(lines) - 1)]:
            when = relative_time(row.completed)
            lines.append(paint('✓ ', jade) + cell(literal(row.label), room - 2 - width(when), ink)
                         + paint(when, muted))
    elif not active and not recent:
        lines.append(cell('暂无在线任务', room, muted))
    if len(lines) < limit - 1:
        lines.append(paint('─' * room, rule))
    lines.append(cell('点击展开', room - 8, green, True) + paint('右键操作', muted))
    return lines


if __name__ == '__main__':
    if sys.argv[1] == '--hover':
        try:
            try:
                tasks = data.poll(HOME, STATE)
            except sqlite3.Error:
                tasks = data.Activity()
            if tasks.muted:
                tasks.notices.clear()
            records = history(HOME, True)
            try:
                summaries = data.summaries(HOME)
                for record in records:
                    if record.id in summaries:
                        record.completed = summaries[record.id][2]
            except sqlite3.Error:
                pass
            owner = data.account(HOME)
            quotas = data.quotas(HOME, records, owner)
            lines = preview(snapshot(records, preferences(), tasks), int(sys.argv[2]), int(sys.argv[3]),
                            owner, quotas)
        except (OSError, sqlite3.Error, ValueError, subprocess.SubprocessError):
            lines = ['暂时无法读取会话', '点击展开']
        print(int(time.time()), *lines, sep='|')
    else:
        curses.wrapper(dashboard, *sys.argv[1:])
