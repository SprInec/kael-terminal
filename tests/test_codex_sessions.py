import base64
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'config/tmux'))
try:
    import codex_sessions as browser
    import status
finally:
    sys.path.pop(0)


UID = '01234567-1234-1234-1234-0123456789ab'


class MarkdownTest(unittest.TestCase):
    def render(self, text, room=60):
        from types import SimpleNamespace
        ui = SimpleNamespace(TEXT=1, MINT=2, STAT_BUSY=3, STAT_ON=4, DIM=5, SECONDARY=6,
                             CAP=7, AMBER=8, JADE=9, RULE=10, ACCENT=11)
        rows = list(browser.codex_markdown.render(text, room, ui))
        for line, spans in rows:
            self.assertEqual(line, ''.join(value for value, _ in spans))
            self.assertLessEqual(status.width(line), room)
        return rows

    def test_markdown_blocks_and_inline(self):
        rows = self.render('## 标题\n\n- [x] **完成** *强调* `code`\n> 引用\n1. [链接](https://example.org)')
        self.assertEqual([line for line, _ in rows], [
            '▌ 标题', '', '✓ 完成 强调 code', '│ 引用', '1. 链接 (https://example.org)'])
        for span in [('完成', 3), ('强调', 8), ('code', 7)]:
            self.assertIn(span, rows[2][1])

    def test_code_is_literal_and_control_free(self):
        rows = self.render('```python\n    # **注释**\n\tprint(1)\x1b\n```\n---', 24)
        self.assertIn('python', rows[0][0])
        self.assertEqual(rows[1][0], '│     # **注释**')
        self.assertEqual(rows[2][0], '│     print(1)')
        self.assertEqual(rows[-1][0], '─' * 24)

    def test_tables_and_wrapping(self):
        source = '| 名称 | 结果 |\n| :--- | ---: |\n| **中文** | `ok` |\n\n- [ ] ' + '长文本' * 8
        for room in range(8, 60):
            rows = self.render(source, room)
            text = ''.join(line for line, _ in rows)
            self.assertIn('中文', text)
            self.assertIn('ok', text)
            self.assertNotIn('**', text)
            self.assertEqual(text.count('长'), 8)
        self.assertIn('┼', rows[1][0])


class SessionsTest(unittest.TestCase):
    def test_delete_targets_and_live_protection(self):
        one = browser.Thread(UID, '/work', 'first')
        two = browser.Thread('1' + UID[1:], '/work', 'second', archived=True)
        child = browser.Thread('2' + UID[1:], '/work/sub', 'third', target='%8')
        rows = [one, two, child]
        self.assertEqual(browser.deletion_target(rows, one, '/work', True), ('/work', [one.id, two.id]))
        self.assertEqual(browser.deletion_target(rows, one, '/work', False), (UID, [UID]))
        with self.assertRaises(ValueError):
            browser.deletion_target(rows, one, '', True)
        with self.assertRaises(ValueError):
            browser.deletion_target(rows, child, '', False)
        two.background = True
        with self.assertRaises(ValueError):
            browser.deletion_target(rows, one, '/work', True)
        ws = browser.Workspace()
        self.assertIn(('删除项目', 'x'), browser.actions_for(one, '/work', True, ws))
        self.assertIn(('删除会话', 'x'), browser.actions_for(one, '', False, ws))
        self.assertNotIn(('删除会话', 'x'), browser.actions_for(child, '', False, ws))

    def test_trash_scoped_restore_and_new_sessions(self):
        data = browser.data
        one = browser.Thread(UID, '/work', 'first')
        two = browser.Thread('1' + UID[1:], '/work', 'second')
        new = browser.Thread('2' + UID[1:], '/work', 'new')
        with tempfile.TemporaryDirectory() as temp, patch.object(browser, 'codex_panes', return_value={}):
            home = Path(temp)
            state = home / 'local'
            data.move_to_trash(home, state, one.id, [one.id])
            data.move_to_trash(home, state, '/work', [one.id, two.id])
            tasks = data.poll(home, state)
            ws = browser.Workspace()
            ws.trash = tasks.trash
            self.assertEqual(ws.folders([], '/work'), [''])
            self.assertIn('/work', ws.folders([new], '/work'))
            self.assertEqual(browser.snapshot([one, two, new], {}, tasks), [new])
            self.assertEqual(data.poll(home / 'other', state).trash, {})
            tasks.active[one.id] = 123
            self.assertEqual(len(browser.snapshot([one, two], {}, tasks)), 1)
            data.restore_trash(home, state, '/work')
            self.assertEqual(data.poll(home, state).trash, {one.id: one.id})
            data.restore_trash(home, state, one.id)
            self.assertEqual(data.poll(home, state).trash, {})

    def test_footer_wraps_at_cell_boundary(self):
        pairs = [('Space', '项目栏'), ('q', '退出'), ('a', '归档/还原')]
        def layout(columns, rows=2):
            return list(browser.shortcut_positions(pairs, str, columns, rows))
        self.assertEqual([y for y, *_ in layout(60)], [0, 0, 0])
        self.assertEqual([y for y, *_ in layout(40)], [0, 0, 0])
        self.assertEqual([y for y, *_ in layout(30)], [0, 0, 1])
        self.assertEqual(layout(30, 1), layout(30)[:2])
        for columns in range(18, 60):
            for _, x, key, title in layout(columns):
                self.assertLess(x + status.width(key + title) + 3, columns)

    def test_project_dot_keeps_selection_background(self):
        from types import SimpleNamespace
        import runpy
        ui = SimpleNamespace(**runpy.run_path(str(Path(browser.__file__).parents[2] / 'bin/kael_ui.py')))
        ws = browser.Workspace()
        ws.cwd = '/work'
        ws.groups = [('最近访问', ['/work'])]
        for state in ('在线', '执行中', '待确认'):
            rows = [browser.Thread(UID, ws.cwd, '测试', status=state, target='%1')]
            for project in ('', ws.cwd):
                dots = []
                def put(y, x, text, style, *args):
                    if text == '●':
                        dots.append(style)
                browser.project_column(SimpleNamespace(put=put), ui, ws, [], project, False,
                                       rows, 0, 10, 35, {}, '')
                self.assertEqual(len(dots), 1)
                self.assertEqual(ui.COLORS[dots[0]], ui.COLORS[browser.state_color(ui, state)])
                self.assertEqual(ui.BACKGROUNDS.get(dots[0]), ui.HIGHLIGHT if project else None)

    def test_account_preview_and_privacy(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            auth = home / 'auth.json'
            for invalid in (None, '{', '[]', '{"tokens":{"id_token":"a.!.b"}}'):
                if invalid:
                    auth.write_text(invalid)
                self.assertEqual(browser.data.account(home).mode, '账号未知')
            auth.write_text('{"OPENAI_API_KEY":"secret"}')
            self.assertEqual(browser.data.account(home), browser.data.Account('API Key'))
            claims = {'email': '#|private@example.org', 'https://api.openai.com/auth': {
                'chatgpt_plan_type': 'plus', 'chatgpt_subscription_active_until': '2030-01-02T12:00:00'}}
            token = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')
            auth.write_text(json.dumps({'tokens': {'id_token': f'a.{token}.b', 'refresh_token': 'secret'}}))
            account = browser.data.account(home)
            self.assertEqual(account.until, '2030-01-02')
            self.assertEqual(account.email, '#|private@example.org')
            spans = list(browser.account_spans(account, 60, 1, 2, 3, 4, 5))
            self.assertEqual(spans[-2:], [(' │ ', 5), ('订阅至 2030-01-02', 4)])
            for room in range(len(account.email) + 2, 61):
                text = ''.join(s for s, _ in browser.account_spans(account, room, 1, 2, 3, 4, 5))
                self.assertIn('＃｜private@example.org', text)
                self.assertLessEqual(status.width(text), room)
            rows = [browser.Thread(UID, '/tmp', '任务', target='%1', status='待确认', notice='已完成')]
            for cols in (22, 36, 66):
                for height in range(6, 19):
                    lines = browser.preview(rows, cols, height, account)
                    self.assertLessEqual(len(lines), height - 3)
                    for line in lines:
                        plain = re.sub(r'#\[[^]]*\]', '', line)
                        self.assertNotRegex(plain, r'secret|[|#]')
                        self.assertLessEqual(status.width(plain), cols - 6)
            for value in ('ChatGPT Plus', '＃｜private@example.org', '2030-01-02'):
                self.assertIn(value, lines[0])

    def test_hover_quota_bars_and_task_priority(self):
        data = browser.data
        owner = data.Account('ChatGPT', 'demo@example.org', 'Plus')
        quotas = {data.WEEK: data.Quota(78, 2000), data.FIVE_HOURS: data.Quota(7, 1300)}
        rows = [browser.Thread(UID, '/tmp', '审批', status='待确认', target='%1', notice='已完成')]
        with patch.object(browser.time, 'time', return_value=1000):
            for columns in range(22, 67):
                for height in (6, 7, 8, 9, 10, 20):
                    lines = browser.preview(rows, columns, height, owner, quotas)
                    self.assertLessEqual(len(lines), height - 3)
                    for line in lines:
                        self.assertLessEqual(status.width(re.sub(r'#\[[^]]*\]', '', line)), columns - 6)
                    self.assertIn('◆ 待确认', ''.join(lines))
                    self.assertIn('右键操作', lines[-1])
                    if height >= 8:
                        self.assertIn('78%', lines[1])
                        self.assertIn('━', lines[1])
                    if height >= 9:
                        self.assertIn('7%', lines[2])
                        self.assertIn('#ff746c', lines[2])
            pro = data.Account('ChatGPT', plan='Pro')
            self.assertNotIn('5 小时', ''.join(browser.preview([], 80, 24, pro, quotas)))
            self.assertNotIn('周剩余', ''.join(browser.preview([], 80, 24, data.Account('API Key'), quotas)))
        self.assertNotIn('78%', ''.join(browser.preview([], 80, 24, owner, quotas)))

    def test_quota_windows_are_scoped_and_expire(self):
        data = browser.data
        owner = data.Account('ChatGPT', plan='Plus', account_id='a', user_id='u')
        with tempfile.TemporaryDirectory() as temp, patch.object(data.time, 'time', return_value=1000):
            home = Path(temp)
            (home / 'sessions').mkdir()
            rows = []
            for index, (account, user, used) in enumerate([('a', 'u', 70), ('a', 'u', 30),
                                                         ('a', 'v', 90), ('b', 'u', 100)]):
                path = home / 'sessions' / f'{index}.jsonl'
                rows.append(browser.Thread(UID, '/tmp', '', rollout=str(path)))
                meta = {'payload': {'creator_account_id': account, 'creator_user_id': user}}
                limits = {'limit_id': 'codex', 'primary': {'window_minutes': data.WEEK,
                          'used_percent': used, 'resets_at': 2000},
                          'secondary': {'window_minutes': data.FIVE_HOURS, 'used_percent': 10, 'resets_at': 999}}
                event = {'type': 'event_msg', 'timestamp': f'1970-01-01T00:01:0{index}Z',
                         'payload': {'type': 'token_count', 'rate_limits': limits}}
                path.write_text(json.dumps(meta) + '\n' + json.dumps(event) + '\n{')
            self.assertEqual(data.quotas(home, rows, owner), {data.WEEK: data.Quota(70, 2000)})
            self.assertEqual(data.quotas(home, rows, data.Account('API Key')), {})

    def test_quota_header_width_and_plan(self):
        from types import SimpleNamespace
        ui = SimpleNamespace(MINT=1, AMBER=2, INK=3, DIM=4, CORAL=5, JADE=6, RULE=7, SECONDARY=8)
        ws = browser.Workspace()
        data = browser.data
        ws.quotas = {data.WEEK: data.Quota(40, 2000), data.FIVE_HOURS: data.Quota(9, 1200)}
        with patch.object(browser.time, 'time', return_value=1000):
            for w in range(44, 221):
                for plan in ('Plus', 'Pro'):
                    ws.account = data.Account('ChatGPT', 'alice@example.org', plan)
                    cells = set()
                    labels = []
                    def put(y, x, label, color):
                        labels.append(label)
                        for col in range(x, x + status.width(label)):
                            self.assertLess(col, w - 1)
                            self.assertNotIn((y, col), cells)
                            cells.add((y, col))
                    browser.draw_account(put, ui, ws, 20, 1, w - 22, w, 4)
                    text = ''.join(labels)
                    self.assertIn('40%', text)
                    self.assertEqual('9%' in text, plan == 'Plus')
                    self.assertIn('重置', text)

    def test_index_is_read_only_and_filters_background_jobs(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            self.assertEqual(browser.history(home), [])
            (home / 'state_9.sqlite').touch()
            db = sqlite3.connect(home / 'state_10.sqlite')
            db.execute('create table threads(id, cwd, title, updated_at, archived, source, name)')
            for source, archived in [('cli', 0), ('vscode', 0), ('cli', 1), ('exec', 0), ('subagent', 0)]:
                db.execute('insert into threads values(?,?,?,?,?,?,?)',
                           (UID, temp, '标题', 1, archived, source, '别名' if source == 'cli' else None))
            db.commit()
            db.close()
            self.assertCountEqual([r.title for r in browser.history(home)], ['别名', '标题'])
            with patch.object(browser, 'STATE', home / 'local'):
                browser.preferences(browser.Thread(UID, temp, '', alias='new', pinned=True))
                self.assertEqual(browser.preferences()[UID], ('new', 1, 0))
                self.assertCountEqual([r.title for r in browser.history(home)], ['别名', '标题'])

    def test_foreground_window_and_live_state(self):
        output = '$0:@1.%1 101 node\n$1:@1.%1 101 node\n$0:@2.%2 102 bash\n'
        with patch.object(status.subprocess, 'check_output', return_value=output), \
                patch.object(status, 'foreground_processes', return_value=[102]), \
                patch.object(status, 'cli_at_pid', return_value='codex'):
            self.assertEqual(status.codex_panes(), {'%1': ('$0:@1.%1', 102)})
        with patch.object(browser, 'codex_panes', return_value={'%1': ('$0:@1.%1', 102)}), \
                patch.object(browser, 'writer_id', return_value={UID}), \
                patch.object(browser, 'tmux', return_value='Working (esc to interrupt)') as call:
            result = browser.snapshot([browser.Thread(UID, '/tmp', 'hello')], {})
            self.assertEqual(len(result), 1)
            self.assertEqual(result[0].status, '执行中')
            browser.open_thread(result[0], '/tmp', 'client', '$0')
            call.assert_called_with('switch-client', '-c', 'client', '-t', '$0:@1.%1')
        self.assertEqual(browser.activity('Enter to confirm'), '待确认')

    def test_hover_limits_and_escaping(self):
        rows = [browser.Thread(UID, '/tmp', '#[bold]|\x1b' + '中文' * 60),
                browser.Thread(UID, '/tmp', 'hidden', archived=True)]
        for columns in (22, 45, 100):
            lines = browser.preview(rows, columns, 10)
            self.assertLessEqual(len(lines), 7)
            for line in lines:
                self.assertNotRegex(line, r'\||#\[bold\]|\x1b|hidden')
                self.assertLessEqual(status.width(re.sub(r'#\[[^]]*\]', '', line)), min(columns - 6, 60))

    def test_id_click_bounds_and_full_value(self):
        for columns in (22, 44, 90):
            hits, labels = {}, []
            end = browser.draw_id(lambda y, x, label, colour: labels.append(label),
                                  hits, 6, columns, UID, 1, False)
            self.assertLessEqual(end, columns - 2)
            self.assertEqual(hits['copy', 6, end - 1], UID)
            self.assertNotIn(('copy', 6, end), hits)
            self.assertNotIn(('copy', 6, 1), hits)
            if columns >= 44:
                self.assertIn(UID, labels[0])

    def test_safe_resume_arguments(self):
        with tempfile.TemporaryDirectory(prefix='foo # $(id) ') as cwd, \
                patch.object(browser.shutil, 'which', return_value='/bin/codex'), \
                patch.object(browser, 'tmux') as call:
            row = browser.Thread(UID, cwd, 'title')
            browser.open_thread(row, cwd, 'client', '$0')
            call.assert_called_once_with('new-window', '-t', '$0:', '-c', cwd.replace('#', '##'),
                                         '-n', 'Codex', 'codex', '-C', cwd, 'resume', UID)
            row.id = '--last'
            self.assertRaises(ValueError, browser.open_thread, row, cwd, 'client', '$0')
        self.assertFalse(os.path.exists(cwd))

    def test_live_indicators_and_priority(self):
        panes = {'%1': None, '%2': None, '%3': None}
        with patch.object(status, 'codex_panes', return_value=panes), \
                patch.object(status.subprocess, 'check_output', side_effect=[
                    'esc to interrupt', 'Enter to confirm', 'ready']):
            self.assertEqual(status.codex_counts(), (3, 1, 1))
        for room, expected in [(3, '󸂀 3'), (6, '󸂀 3 ◆1'), (9, '󸂀 3 ◆1 ▶1')]:
            text, styles = status.codex_field(3, 1, 1, room, '#aaaaaa')
            self.assertEqual(text, expected)
            self.assertIn('range=control|4', styles)
        rows = [browser.Thread(UID, '/tmp', state, status=state, target='%1')
                for state in ('在线', '执行中', '待确认')]
        for cols in (22, 32, 42, 80, 180):
            for height in (6, 8, 12, 40):
                lines = browser.preview(rows, cols, height)
                self.assertLessEqual(len(lines), height - 3)
                for line in lines:
                    self.assertLessEqual(status.width(re.sub(r'#\[[^]]*\]', '', line)), min(60, cols - 6))
        preview = browser.preview(rows, 80, 30)
        self.assertIn('◆ 待确认', preview[2])
        self.assertIn('▶ 执行中', preview[3])
        self.assertIn('● 在线', preview[4])

    def test_badge_width_and_click_target(self):
        with patch.object(status, 'telemetry', return_value=([10], [20])), \
                patch.object(status, 'git_status', return_value=('topic', '=2', '')):
            for columns in range(38, 231):
                rendered = status.render('/tmp', columns, '/', 'kael', online=3)
                plain = re.sub(r'#\[[^]]*\]', '', rendered)
                self.assertIn('=2', plain)
                self.assertLessEqual(status.width(plain), columns - 18 - max(12, columns // 5))
                if columns >= 80:
                    self.assertIn('󸂀 3', plain)
                    self.assertNotIn('Codex', plain)
                    self.assertIn('range=control|4', rendered)


class WorkspaceTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.state = self.home / 'kael'
        self.db = sqlite3.connect(self.home / 'thread_history_1.sqlite')
        self.addCleanup(self.db.close)
        self.db.executescript('''
            create table thread_turns(thread_id,turn_id,status,started_at,completed_at,duration_ms,rollout_ordinal);
            create table thread_items(thread_id,item_type,item_json,rollout_ordinal);
        ''')
        index = sqlite3.connect(self.home / 'state_5.sqlite')
        index.execute('create table threads(id, source, archived, updated_at, originator)')
        index.execute("insert into threads values(?, 'exec', 0, 500, 'codex_exec')", (UID,))
        index.commit()
        index.close()
        self.row = browser.Thread(UID, '/tmp', 'Test')

    def test_background_notices_are_deduplicated_and_readable(self):
        data = browser.data
        self.db.execute("insert into thread_turns values(?, 'a','inProgress',500,null,null,1)", (UID,))
        self.db.commit()
        with patch.object(data.time, 'time', return_value=505), patch.object(browser, 'codex_panes', return_value={}):
            def check():
                return data.poll(self.home, self.state)

            tasks = check()
            self.assertEqual(tasks.active, {UID: 500})
            row, = browser.snapshot([self.row], {}, tasks)
            self.assertTrue(row.background)
            self.assertEqual(row.status, '执行中')
            self.db.execute("update thread_turns set status='completed',completed_at=506,duration_ms=6000")
            self.db.commit()
            self.assertEqual(check().notices, {UID: ('completed', 506)})
            data.move_to_trash(self.home, self.state, UID, [UID])
            self.assertEqual(check().notices, {})
            data.restore_trash(self.home, self.state, UID)
            self.assertIn(UID, check().notices)
            data.mark_read(self.home, self.state, UID)
            self.assertEqual(check().notices, {})
            self.db.execute("insert into thread_turns values(?, 'b','failed',507,508,1000,2)", (UID,))
            self.db.commit()
            data.settings(self.state, 'mute', '1')
            tasks = check()
            self.assertTrue(tasks.muted)
            row, = browser.snapshot([self.row], {}, tasks, data.outcomes(self.home))
            self.assertEqual(row.status, '失败')
            self.assertEqual(browser.Workspace().filter([row], 5, ''), [row])
            data.mark_read(self.home, self.state)
            self.assertEqual(check().notices, {})

    def test_event_timeline_keeps_read_results_and_distinct_turns(self):
        data = browser.data
        self.db.execute('alter table thread_items add column turn_id')
        self.db.execute('insert into thread_items values(?,?,?,?,?)',
                        (UID, 'agentMessage', '{"type":"agentMessage","text":"first reply"}', 1, 'a'))
        self.db.commit()
        with patch.object(data.time, 'time', return_value=1000):
            for _ in range(2):
                data.note_approval(self.home, self.state, UID, 'a')
            with data.local(self.state) as db:
                for turn, stamp, kind in [('a', 1001, 'completed'), ('b', 1002, 'failed')]:
                    db.execute('insert into notices values(?,?,?,?,?,1)', (str(self.home), UID, turn, kind, stamp))
            data.mark_read(self.home, self.state, UID, 'a')
            workspace = browser.Workspace()
            workspace.events = data.notice_history(self.home, self.state)
            rows = workspace.filter([self.row], 6, '')
            self.assertEqual([r.outcome for r in rows], ['失败', '已完成', '待确认'])
            self.assertEqual([r.notice for r in rows], ['失败', '', ''])
            self.assertEqual(len({r.identity for r in rows}), 3)
            self.assertEqual(data.event_messages(self.home, rows[1]), {'assistant': 'first reply'})
            self.assertEqual(data.event_messages(self.home, rows[0]), {})
            self.assertEqual(data.notice_history(self.home, self.home / 'another'), [])
        with patch.object(data.time, 'time', return_value=1000 + 86400 * 10):
            events = data.notice_history(self.home, self.state)
            self.assertEqual(len(events), 3)
            self.assertFalse(any(r[-1] for r in events))
        with patch.object(data.time, 'time', return_value=1000 + 86400 * 31):
            self.assertEqual(data.notice_history(self.home, self.state), [])

    def test_match_and_fallback_never_render_internal_address(self):
        with patch.object(browser, 'codex_panes', return_value={'%12': ('$0:@0.%12', 123)}), \
                patch.object(browser, 'writer_id', return_value=set()), \
                patch.object(browser, 'resumed_id', return_value=''), \
                patch.object(browser, 'HOME', self.home), \
                patch.object(browser.os, 'readlink', return_value='/tmp'), \
                patch.object(browser, 'tmux', side_effect=lambda cmd, *args: '0 2' if cmd == 'display-message' else 'esc to interrupt'):
            tasks = browser.data.Activity(active={UID: 123})
            row, = browser.snapshot([self.row], {}, tasks)
            self.assertEqual(row.id, UID)
            self.assertEqual(row.location, '窗口 0  ·  窗格 2')
            other = browser.Thread('other', '/tmp', 'Other')
            tasks.active['other'] = 123
            rows = browser.snapshot([self.row, other], {}, tasks)
            fallback = next(r for r in rows if r.target)
            self.assertEqual(fallback.label, row.location)
            self.assertNotIn('$0:', ''.join(browser.preview(rows, 90, 24)))

    def test_idle_writer_matching_requires_a_unique_held_lock(self):
        import fcntl
        locks = self.home / 'thread-writer-locks'
        locks.mkdir()
        other = browser.Thread(UID[:-1] + 'c', '/tmp', 'Other')
        rows = {r.id: r for r in (other, self.row)}
        with (locks / (UID + '.lock')).open('w') as first, (locks / (other.id + '.lock')).open('w') as second, \
                patch.object(browser, 'HOME', self.home), patch.object(browser, 'resumed_id', return_value=''):
            def match():
                return browser.match_thread(rows, '/tmp', '', 12, browser.data.Activity(), '在线')
            self.assertIsNone(match())
            fcntl.flock(first, fcntl.LOCK_EX)
            self.assertEqual(match(), self.row)
            fcntl.flock(second, fcntl.LOCK_EX)
            self.assertIsNone(match())

    def test_preview_search_and_metrics(self):
        import json
        import time
        data = browser.data
        entries = [{'type': 'userMessage', 'content': [{'text': '分析最新任务'}]},
                   {'type': 'agentMessage', 'text': 'Result NEEDLE'},
                   {'type': 'commandExecution', 'text': 'hidden'}]
        for i, item in enumerate(entries):
            self.db.execute('insert into thread_items values(?,?,?,?)', (UID, item['type'], json.dumps(item), i))
        self.db.commit()
        folder = self.home / 'sessions'
        folder.mkdir()
        path = folder / 'fixture.jsonl'
        self.row.rollout = str(path)
        path.write_text(json.dumps({'type': 'event_msg', 'payload': {'type': 'token_count', 'info': {
            'last_token_usage': {'total_tokens': 2500}, 'model_context_window': 10000,
            'total_token_usage': {'input_tokens': 123, 'output_tokens': 45, 'cached_input_tokens': 10}
        }}}) + '\n')
        info = data.details(self.home, self.row)
        self.assertEqual(info['user'], '分析最新任务')
        self.assertEqual(info['assistant'], 'Result NEEDLE')
        self.assertEqual(info['used'] / info['size'], .25)
        self.assertEqual(info['cached_input_tokens'], 10)
        for query, expected in [('needle', True), ('任务', True), ('hidden', False)]:
            scan = data.Search(self.home, [self.row], query)
            until = time.monotonic() + 2
            while not scan.done and time.monotonic() < until:
                time.sleep(.01)
            self.assertTrue(scan.done)
            self.assertFalse(scan.error)
            self.assertEqual(UID in scan.hits, expected)

    def test_project_and_fork(self):
        ui = browser.Workspace()
        ui.projects = browser.data.projects(self.state, ('/tmp', '项目别名', True))
        self.assertEqual(ui.folders([self.row], '/work')[1], '/tmp')
        self.assertEqual(ui.filter([self.row], 3, '别名'), [self.row])
        with patch.object(browser.shutil, 'which', return_value='codex'), patch.object(browser, 'tmux') as call:
            self.row.target = '$1:@2.%3'
            browser.open_thread(self.row, '/tmp', 'client', '$1', fork=True)
            self.assertEqual(call.call_args.args[-2:], ('fork', UID))

    def test_shared_icon_colour(self):
        with patch.object(status, 'telemetry', return_value=([10], [20])), \
                patch.object(status, 'git_status', return_value=('topic', '', '')):
            rendered = status.render('/tmp', 237, '/', online=3, busy=2, waiting=1, done=4, failed=1)
            colors = [re.search(r'#\[fg=(#[0-9a-f]+),[^]]*\]' + icon, rendered)[1]
                      for icon in ('󸂀', '', '󰢮')]
            self.assertEqual(len(set(colors)), 1)
            self.assertIn('◆1 !1 ✓4 ▶2', re.sub(r'#\[[^]]*\]', '', rendered))


class LayoutTest(unittest.TestCase):
    def test_grouping_and_counts_track_distinct_threads(self):
        ws = browser.Workspace()
        rows = [browser.Thread(str(i), f'/work/{i}', str(i), updated=100-i) for i in range(10)]
        ws.projects = {'/work/7': ('置顶', True)}
        ws.visits = {'/work/9': 500}
        folders = ws.folders(rows, '/work/0')
        self.assertEqual(folders[:3], ['', '/work/7', '/work/9'])
        self.assertEqual([len(group) for name, group in ws.groups], [1, 6, 3])
        self.assertEqual(len(set(folders)), len(folders))
        ws.folded.add('最近访问')
        self.assertNotIn('/work/9', ws.folders(rows, '/work/0'))
        rows[1].completed = int(browser.time.time())
        rows[1].status = '失败'
        rows[2].status = '执行中'
        rows[2].background = True
        rows[3].status = '待确认'
        rows[3].target = '$0:@1.%3'
        for stat, count in [('今日完成', 1), ('在线', 2), ('执行中', 1), ('待确认', 1)]:
            ws.stats_filter = stat
            self.assertEqual(len(ws.filter(rows, 0, '')), count)

    def test_hover_width_with_long_elapsed_and_full_paths(self):
        rows = [browser.Thread(UID, '/work/中文路径', '项目名称', started=1, status='待确认', target='%1')]
        for columns in range(22, 85):
            for height in (6, 12, 26):
                for line in browser.preview(rows, columns, height):
                    plain = re.sub(r'#\[[^]]*\]', '', line)
                    self.assertLessEqual(status.width(plain), min(60, columns - 6))

    def test_context_and_elapsed_values_in_preview(self):
        with patch.object(browser.data, 'usage', return_value={'used': 12345, 'size': 20000}), \
                patch.object(browser.time, 'time', return_value=1000):
            work = browser.Thread(UID, '/work/项目', '分析日志', target='%3', status='执行中',
                                  started=792, rollout='test')
            done = browser.Thread('abc', '/work/项目', '完成检查', completed=820)
            for cols in range(22, 78):
                lines = browser.preview([work, done], cols, 28)
                plain = [re.sub(r'#\[[^]]*\]', '', line) for line in lines]
                for line in plain:
                    self.assertLessEqual(status.width(line), min(cols - 6, 60))
            joined = '\n'.join(plain)
            for expected in ['03:28', '分析日志', '上下文', '61.7%', '最近完成', '3 分钟前', '右键操作']:
                self.assertIn(expected, joined)

    def test_relative_times_compact_usage_and_drag_bounds(self):
        for val, expected in [(321, '321'), (12345, '12.3K'), (3000000, '3M'), (10200000000, '10.2B')]:
            self.assertEqual(browser.number(val), expected)
        self.assertEqual(browser.relative_time(100, 130), '刚刚')
        self.assertEqual(browser.relative_time(100, 400), '5 分钟前')
        ws = browser.Workspace()
        for col in (72, 120, 156, 200):
            for ratio in (.05, .5, .95):
                ws.split = dict(left=ratio, right=ratio)
                a, b = ws.sizes(col, 31)
                self.assertGreaterEqual(b - a, 46)
                self.assertGreaterEqual(a, 20)
                if col >= 120:
                    self.assertGreaterEqual(col - b, 38)
        ws.focus_mode = True
        self.assertEqual(ws.sizes(200, 31), (0, 0))
