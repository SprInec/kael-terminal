"""Local Codex projections. The Codex databases are opened read-only."""
import base64
from datetime import datetime
from contextlib import contextmanager
from dataclasses import dataclass, field
import json
import os
import re
from pathlib import Path
import sqlite3
import threading
import time


@dataclass(frozen=True)
class Account:
    mode: str
    email: str = ''
    plan: str = ''
    until: str = ''
    account_id: str = field(default='', repr=False)
    user_id: str = field(default='', repr=False)


def token_claims(token):
    # Local display hints only. Never use unverified claims for authorization.
    if isinstance(token, str) and token.count('.') == 2:
        try:
            payload = token.split('.')[1]
            claims = json.loads(base64.urlsafe_b64decode(payload + '=='))
            if isinstance(claims, dict):
                return claims
        except (ValueError, RecursionError):
            pass
    return {}


def account(home):
    unknown = Account('账号未知')
    try:
        auth = json.loads((home / 'auth.json').read_bytes())
    except (OSError, ValueError, RecursionError):
        return unknown
    if not isinstance(auth, dict):
        return unknown
    if auth.get('auth_mode') == 'apikey' or auth.get('OPENAI_API_KEY'):
        return Account('API Key')
    tokens = auth.get('tokens')
    if not isinstance(tokens, dict) or not (tokens.get('id_token') or tokens.get('access_token')):
        return unknown
    identity = token_claims(tokens.get('id_token'))
    access = token_claims(tokens.get('access_token'))
    email = identity.get('email')
    profile = access.get('https://api.openai.com/profile')
    if not email and isinstance(profile, dict):
        email = profile.get('email')
    if not isinstance(email, str) or not re.fullmatch(r'[^@\s]+@[a-zA-Z0-9.-]+', email):
        email = ''
    plan = until = user_id = account_id = ''
    for claims in (identity, access):
        info = claims.get('https://api.openai.com/auth')
        if not isinstance(info, dict):
            continue
        account_id = account_id or info.get('chatgpt_account_id')
        user_id = user_id or info.get('chatgpt_user_id') or info.get('user_id')
        tier = info.get('chatgpt_plan_type')
        if not plan and isinstance(tier, str) and re.fullmatch('[a-zA-Z0-9_-]{1,24}', tier):
            plan = tier.replace('_', ' ').title()
        end = info.get('chatgpt_subscription_active_until')
        if not until and isinstance(end, str):
            try:
                until = datetime.fromisoformat(end.replace('Z', '+00:00')).astimezone().date().isoformat()
            except (ValueError, OverflowError, OSError):
                pass
    if not (identity or access):
        return unknown
    return Account('ChatGPT', email, plan, until, tokens.get('account_id') or account_id, user_id)


WEEK = 7 * 24 * 60
FIVE_HOURS = 5 * 60


@dataclass(frozen=True)
class Quota:
    remaining: float
    reset: int


def quota_snapshot(path, owner):
    # Only consider events from this user in the selected ChatGPT workspace.
    with path.open('rb') as stream:
        meta = json.loads(stream.readline(512 * 1024)).get('payload', {})
        if (meta.get('creator_account_id') != owner.account_id or
                meta.get('creator_user_id') != owner.user_id):
            return
        start = stream.tell()
        size = stream.seek(0, os.SEEK_END)
        stream.seek(max(start, size - 512 * 1024))
        for line in reversed(stream.readlines()):
            if b'"rate_limits"' not in line or not line.startswith(b'{'):
                continue
            try:
                event = json.loads(line)
                payload = event.get('payload')
                limits = payload.get('rate_limits')
                if (event.get('type') != 'event_msg' or payload.get('type') != 'token_count'
                        or limits.get('limit_id') != 'codex'):
                    continue
                plan = limits.get('plan_type')
                if plan and owner.plan and plan.lower() != owner.plan.lower():
                    continue
                stamp = datetime.fromisoformat(event['timestamp'].replace('Z', '+00:00')).timestamp()
                return stamp, limits
            except (ValueError, KeyError, AttributeError, OverflowError, OSError):
                continue


def quotas(home, records, owner):
    if not owner.account_id or not owner.user_id:
        return {}
    root = (home / 'sessions').resolve()
    latest_snapshot = None
    for row in records[:8]:
        if not row.rollout:
            continue
        try:
            path = Path(row.rollout).resolve()
            if not path.is_relative_to(root) or path.suffix != '.jsonl':
                continue
            snapshot = quota_snapshot(path, owner)
            if snapshot and (not latest_snapshot or snapshot[0] > latest_snapshot[0]):
                latest_snapshot = snapshot
        except (OSError, ValueError, AttributeError, RecursionError):
            continue
    result = {}
    if latest_snapshot:
        for key in ('primary', 'secondary'):
            window = latest_snapshot[1].get(key)
            if not isinstance(window, dict):
                continue
            minutes = window.get('window_minutes')
            used, reset = window.get('used_percent'), window.get('resets_at')
            if (minutes in (WEEK, FIVE_HOURS) and type(used) in (int, float) and 0 <= used <= 100
                    and type(reset) is int and time.time() < reset <= time.time() + minutes * 60 + 300):
                result[minutes] = Quota(100 - used, reset)
    return result


def latest(home, prefix):
    versions = {int(p.stem[len(prefix):]): p for p in home.glob(prefix + '*.sqlite')
                if p.stem[len(prefix):].isdigit()}
    return versions[max(versions)] if versions else None


def uri(path):
    return path.absolute().as_uri() + '?mode=ro'


@contextmanager
def projection(home):
    path = latest(home, 'thread_history_')
    db = sqlite3.connect(uri(path), uri=True, timeout=.15) if path else None
    try:
        yield db
    finally:
        if db is not None:
            db.close()


@contextmanager
def local(state):
    state.mkdir(parents=True, mode=0o700, exist_ok=True)
    db = sqlite3.connect(state / 'codex-sessions.sqlite', timeout=.2)
    try:
        with db:
            db.execute('create table if not exists projects(path text primary key, alias text, pin int)')
            db.execute('create table if not exists settings(key text primary key, value text)')
            db.execute('''create table if not exists notices(
                home text, uid text, turn text, kind text, stamp int, unread int,
                primary key(home, uid, turn))''')
            db.execute('''create table if not exists trash(
                home text, item text, batch text, stamp real, primary key(home, item))''')
            yield db
    finally:
        db.close()


def trash_items(db, home):
    return dict(db.execute('select item,batch from trash where home=? order by stamp desc', (str(home),)))


def move_to_trash(home, state, batch, uids):
    # A project batch contains the exact path and a snapshot of its session IDs.
    # New sessions in the same directory must remain visible.
    stamp = time.time()
    with local(state) as db:
        db.executemany('insert or ignore into trash values(?,?,?,?)',
                       ((str(home), item, batch, stamp) for item in dict.fromkeys([batch, *uids])))


def restore_trash(home, state, batch):
    with local(state) as db:
        db.execute('delete from trash where home=? and batch=?', (str(home), batch))


def settings(state, key=None, value=None):
    with local(state) as db:
        if key:
            db.execute('insert or replace into settings values(?,?)', (key, value))
        return dict(db.execute('select key,value from settings'))


def projects(state, change=None):
    with local(state) as db:
        if change:
            db.execute('insert or replace into projects values(?,?,?)', change)
        return {path: (alias, pin) for path, alias, pin in db.execute('select * from projects')}


def visits(state, path=None):
    with local(state) as db:
        db.execute('create table if not exists visits(path text primary key, stamp real)')
        if path:
            db.execute('insert or replace into visits values(?,?)', (path, time.time()))
        return dict(db.execute('select path,stamp from visits'))


def mark_read(home, state, uid=None, turn=None):
    with local(state) as db:
        db.execute('update notices set unread=0 where home=? and (? is null or uid=?) '
                   'and (? is null or turn=?)', (str(home), uid, uid, turn, turn))


def notice_history(home, state):
    """Each outcome is retained separately. Never copy chat text into this store."""
    now = int(time.time())
    with local(state) as db:
        return db.execute("""select uid,turn,kind,stamp,unread and stamp>=?
                             from notices where home=? and stamp>=?
                             order by stamp desc, rowid desc""",
                          (now - 86400, str(home), now - 30 * 86400)).fetchall()


def note_approval(home, state, uid, turn):
    # A persistent prompt appears in many samples. Keep the first observation.
    with local(state) as db:
        db.execute("insert or ignore into notices values(?,?,?,'approval',?,0)",
                   (str(home), uid, 'approval:' + turn, int(time.time())))


def event_messages(home, row):
    with projection(home) as db:
        if db is None:
            return {}
        result = {}
        turn = row.event.removeprefix('approval:')
        for (raw,) in db.execute("""select item_json from thread_items where thread_id=? and turn_id=?
                                    and item_type in ('userMessage','agentMessage')
                                    order by rollout_ordinal desc""", (row.id, turn)):
            role, value = message(json.loads(raw))
            if role and role not in result and isinstance(value, str) and value.strip():
                result[role] = value[:3000].rstrip()
                if len(result) == 2:
                    break
        return result


@dataclass
class Activity:
    active: dict = field(default_factory=dict)
    notices: dict = field(default_factory=dict)
    muted: bool = False
    turns: dict = field(default_factory=dict)
    trash: dict = field(default_factory=dict)


def locked_writers(home, uids):
    """Ignore leftover .lock files. Only an actual kernel lock counts."""
    locks = {}
    for uid in uids:
        if not re.fullmatch(r'[0-9a-f-]{36}', uid):
            continue
        try:
            stat = (home / 'thread-writer-locks' / (uid + '.lock')).stat()
        except OSError:
            continue
        key = f'{os.major(stat.st_dev):02x}:{os.minor(stat.st_dev):02x}:{stat.st_ino}'
        locks[key] = uid
    if not locks:
        return set()
    try:
        with open('/proc/locks', encoding='ascii') as stream:
            return {locks[token] for line in stream if '->' not in line
                    for token in line.split() if token in locks}
    except OSError:
        return set()


def poll(home, state):
    """Collect explicit turn outcomes, not an idle screen or a disappearing pane."""
    result = Activity()
    index = latest(home, 'state_')
    if not index or not latest(home, 'thread_history_'):
        if (state / 'codex-sessions.sqlite').exists():
            with local(state) as cache:
                result.trash = trash_items(cache, home)
        return result
    now = int(time.time())
    scope = str(home)
    with local(state) as cache, projection(home) as db:
        if db is None:
            return result
        result.trash = trash_items(cache, home)
        opts = dict(cache.execute('select key,value from settings'))
        result.muted = opts.get('mute') == '1'
        key = 'since:' + scope
        if key not in opts:
            cache.execute('insert or ignore into settings values(?,?)', (key, str(now)))
        # Keep an overlap for late commits and concurrent status jobs. Never
        # re-mark a read turn, even if the CLI rewrites its projection.
        since = max(int(opts.get(key, now)), now - 86400)
        db.execute('attach database ? as idx', (uri(index),))
        cols = {c[1] for c in db.execute('pragma idx.table_info(threads)')}
        origin = " or (source='vscode' and originator='codex-tui')" if 'originator' in cols else ''
        sql = f"""select thread_id,turn_id,status,started_at,completed_at,updated_at
                  from thread_turns t join idx.threads on id=t.thread_id
                  where archived=0 and (source in ('cli','exec'){origin})
                  and ((status='inProgress' and not exists
                       (select 1 from thread_turns newer where newer.thread_id=t.thread_id
                        and newer.rollout_ordinal>t.rollout_ordinal)) or
                       (status in ('completed','failed','interrupted') and completed_at>=?))
                  order by t.rollout_ordinal"""
        for uid, turn, status, started, ended, updated in db.execute(sql, (since,)):
            if status == 'inProgress':
                if max(updated or 0, started or 0) >= now - 300 or locked_writers(home, [uid]):
                    result.active[uid] = started
                    result.turns[uid] = turn
            else:
                result.active.pop(uid, None)
                cache.execute('insert or ignore into notices values(?,?,?,?,?,1)',
                              (scope, uid, turn, status, ended))
        result.notices = {uid: (kind, stamp) for uid, kind, stamp in cache.execute(
            'select uid,kind,stamp from notices where home=? and unread=1 and stamp>=? order by stamp',
            (scope, now - 86400)) if uid not in result.trash or uid in result.active}
        if int(opts.get(key, now)) < now - 300:
            cache.execute('update settings set value=? where key=?', (str(now - 120), key))
            cache.execute('delete from notices where stamp<?', (now - 30 * 86400,))
    return result


def live_hints(home, turns):
    # Only expose a category when the current turn has an unfinished tool.
    kinds = {'commandExecution': '正在执行命令', 'fileChange': '正在编辑文件',
             'webSearch': '正在搜索', 'mcpToolCall': '正在调用工具'}
    result = {}
    if turns:
        with projection(home) as db:
            if db is not None:
                for uid, turn in turns.items():
                    item = db.execute('''select item_type from thread_items where thread_id=? and turn_id=?
                        and started_at_ms is not null and completed_at_ms is null
                        order by rollout_ordinal desc limit 1''', (uid, turn)).fetchone()
                    if item and item[0] in kinds:
                        result[uid] = kinds[item[0]]
    return result


def summaries(home):
    """Latest turn, duration and most recent completion per conversation."""
    with projection(home) as db:
        if db is None:
            return {}
        result = {}
        for uid, status, ms, ended in db.execute(
                'select thread_id,status,duration_ms,completed_at from thread_turns '
                'order by thread_id,rollout_ordinal'):
            done = ended if status == 'completed' else result.get(uid, (None, None, 0))[2]
            result[uid] = (status, ms, done or 0)
        return result


def outcomes(home):
    return {uid: record[0] for uid, record in summaries(home).items()}


def rollout(home, row, tail=False, stop=None):
    if not row.rollout:
        return
    path = Path(row.rollout).resolve()
    if not path.is_relative_to((home / 'sessions').resolve()) or path.suffix != '.jsonl':
        return
    try:
        with path.open('rb') as stream:
            if tail and path.stat().st_size > 1024 * 1024:
                stream.seek(-1024 * 1024, os.SEEK_END)
                stream.readline()
            for line in stream:
                if stop and stop.is_set():
                    return
                try:
                    event = json.loads(line)
                    part = event.get('payload')
                    if isinstance(part, dict):
                        yield event.get('type'), part
                except (ValueError, AttributeError):
                    continue
    except OSError:
        return


def message(part):
    kind = part.get('type')
    if kind in ('user_message', 'agent_message'):
        return ('user' if kind == 'user_message' else 'assistant', part.get('message'))
    if kind == 'agentMessage':
        return 'assistant', part.get('text')
    if kind == 'userMessage':
        return 'user', ' '.join(c['text'] for c in part.get('content', [])
                                if isinstance(c, dict) and isinstance(c.get('text'), str))
    if kind == 'message' and part.get('role') in ('user', 'assistant'):
        text = ' '.join(c['text'] for c in part.get('content', [])
                        if isinstance(c, dict) and isinstance(c.get('text'), str))
        if not text.startswith(('<environment_context>', '# AGENTS.md instructions')):
            return part['role'], text
    return '', ''


def messages(db, home, row, stop=None, preview=False, chronological=False):
    found = False
    if db is not None:
        try:
            sql = """select item_json from thread_items where thread_id=?
                     and item_type in ('userMessage','agentMessage') order by rollout_ordinal desc"""
            if chronological:
                sql = sql.removesuffix(' desc')
            for (data,) in db.execute(sql, (row.id,)):
                if stop and stop.is_set():
                    return
                try:
                    role, text = message(json.loads(data))
                except (ValueError, TypeError, AttributeError):
                    continue
                if role and isinstance(text, str) and text.strip():
                    found = True
                    yield role, text
        except sqlite3.Error:
            pass
    if not found:
        pairs = []
        for kind, part in rollout(home, row, tail=preview, stop=stop):
            if kind not in ('event_msg', 'response_item'):
                continue
            role, text = message(part)
            if role and isinstance(text, str) and text.strip():
                if preview:
                    pairs.append((role, text))
                else:
                    yield role, text
        yield from reversed(pairs)


def details(home, row):
    info = dict(model=row.model, effort=row.effort, total=row.tokens)
    with projection(home) as db:
        if db is not None:
            try:
                for status, start, duration in db.execute(
                        'select status,started_at,duration_ms from thread_turns where thread_id=? '
                        'order by rollout_ordinal', (row.id,)):
                    info.update(status=status, start=start, duration=duration)
                    if duration is not None:
                        info['elapsed'] = info.get('elapsed', 0) + duration
            except sqlite3.Error:
                pass
        for role, text in messages(db, home, row, preview=True):
            if role not in info:
                info[role] = text[:3000].rstrip()
            if 'assistant' in info and 'user' in info:
                break
    info.update(usage(home, row))
    return info


def usage(home, row):
    info = {}
    for kind, part in rollout(home, row, tail=True):
        if kind == 'turn_context':
            for key in ('model', 'effort', 'service_tier'):
                if isinstance(part.get(key), str):
                    info[key] = part[key]
        if kind == 'event_msg' and part.get('type') == 'token_count' and isinstance(part.get('info'), dict):
            usage = part['info']
            total = usage.get('total_token_usage') or {}
            last = usage.get('last_token_usage') or {}
            if not isinstance(total, dict) or not isinstance(last, dict):
                continue
            for name in ('input_tokens', 'output_tokens', 'cached_input_tokens', 'total_tokens'):
                if isinstance(total.get(name), int):
                    info[name] = total[name]
            used, size = last.get('total_tokens'), usage.get('model_context_window')
            if isinstance(used, int) and isinstance(size, int) and size > 0:
                info.update(used=used, size=size)
    return info


class Search:
    """A cancellable scan. Only snippets from matching messages live in memory."""
    def __init__(self, home, rows, query):
        self.stop = threading.Event()
        self.hits = {}
        self.progress = 0
        self.total = len(rows)
        self.error = ''
        self.done = False
        threading.Thread(target=self.run, args=(home, rows, query.casefold()), daemon=True).start()

    def run(self, home, rows, needle):
        try:
            with projection(home) as db:
                for row in rows:
                    if self.stop.is_set():
                        break
                    for role, text in messages(db, home, row, self.stop):
                        i = text.casefold().find(needle)
                        if i >= 0:
                            self.hits[row.id] = ' '.join(text[max(0, i-20):i+120].split())
                            break
                    self.progress += 1
        except (OSError, sqlite3.Error) as exc:
            self.error = str(exc)
        finally:
            self.done = True
