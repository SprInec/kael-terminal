import importlib.util
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / 'config/tmux/status.py'
spec = importlib.util.spec_from_file_location('kael_status', path)
status = importlib.util.module_from_spec(spec)
spec.loader.exec_module(status)


def plain(rendered):
    return re.sub(r'#\[[^]]*\]', '', rendered)


class StatusTest(unittest.TestCase):
    def test_calendar_keeps_today_in_short_window(self):
        from datetime import datetime, timezone
        now = datetime(2026, 5, 31, 12, tzinfo=timezone.utc)
        with patch('datetime.datetime') as clock:
            clock.now.return_value.astimezone.return_value = now
            for height in (7, 10, 24):
                rows = list(map(plain, status.preview_rows('clock', Path('/'), 80, height)))
                self.assertLessEqual(len(rows), height - 3)
                self.assertIn('[31]', rows[-1])
                self.assertTrue(all(status.width(row) <= 28 for row in rows))
            compact = status.preview_rows('clock', Path('/'), 24, 6)
            self.assertIn('2026-05-31', plain(compact[0]))

    def test_resource_preview_percentages(self):
        info = dict(MemTotal=1024, MemAvailable=256, SwapTotal=0)
        with patch.object(status, 'memory_info', return_value=info), \
                patch.object(status.shutil, 'disk_usage', return_value=(100, 60, 20)), \
                patch.object(status.sys, 'path', [str(path.parent), *status.sys.path]):
            for kind in ('memory', 'disk'):
                rows = list(map(plain, status.preview_rows(kind, Path('/'), 100, 24)))
                self.assertIn('75%', rows[0])
                self.assertTrue(all(status.width(row) <= 36 for row in rows))
                if kind == 'memory':
                    self.assertIn('未启用', rows[-2])

    def test_history_rate_limit_and_gpu_disappearance(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.dict(os.environ, XDG_CACHE_HOME=directory), \
                patch.object(status.time, 'monotonic', side_effect=[10, 10.4, 11, 12, 20]), \
                patch.object(status.time, 'sleep'), \
                patch.object(status, 'sample_cpu', side_effect=[
                    (100, 10), (200, 90), (300, 170), (400, 225), (500, 250), (600, 300)]), \
                patch.object(status, 'amd_usage', return_value=None), \
                patch.object(status, 'gpu_usage', side_effect=[0, 32, None, 15]):
            self.assertEqual(status.telemetry(), ([20], [0]))
            self.assertEqual(status.telemetry(), ([20], [0]))
            self.assertEqual(status.telemetry(), ([20, 20], [0, 32]))
            self.assertEqual(status.telemetry(), ([20, 20, 45], []))
            self.assertEqual(status.telemetry(), ([50], [15]))

    def test_width_budget_and_no_gpu(self):
        def output(columns, gpu):
            with patch.object(status, 'telemetry', return_value=([5, 90, 100], gpu)), \
                    patch.object(status, 'git_status', return_value=('分支', '', '')):
                text = status.render('/tmp', columns, '/', 'kael', 'b1e969')
            return re.sub(r'#\[[^]]*\]', '', text)
        self.assertIn('GPU ·········⢀ 0%', output(237, [0]))
        self.assertNotIn('GPU', output(237, []))
        self.assertIn('CPU ······⢀⣿ 100%', output(237, []))
        self.assertNotRegex(output(105, [0]), r'[\u2800-\u28ff]')
        for columns in (30, 60, 90, 110, 128, 150, 160, 205, 237):
            self.assertLessEqual(status.width(output(columns, [0])), columns - 12)

    def test_project_breadcrumbs_and_conflict_priority(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(status, 'telemetry', return_value=([99], [8])), \
                patch.object(status, 'git_status', return_value=(
                    'feature/payments', '=3 −1 !2 +3 ?4 ⇡5 ⇣6', '')):
            root = Path(directory) / '仓库'
            leaf = root / 'shared' / '目录'
            leaf.mkdir(parents=True)
            (root / '.git').mkdir()
            for columns in range(38, 261):
                styled = status.render(leaf, columns, '/', 'kael', 'b1e969')
                label = plain(styled)
                self.assertLessEqual(status.width(label), columns - 18 - max(12, columns // 5))
                self.assertIn('=3', label)
                self.assertIn('range=control|3', styled)
                if columns > 55:
                    self.assertIn('payments', label)
            self.assertIn(' 仓库 › shared › 目录', label)
            self.assertIn('range=control|2', styled)
            for colour in status.GIT_COLOURS.values():
                self.assertIn(colour, styled)

    def test_hover_rows_are_literal_and_fit(self):
        with tempfile.TemporaryDirectory() as directory:
            leaf = Path(directory) / '中文 | #[bold]'
            leaf.mkdir()
            (leaf / 'a').write_bytes(b'x')
            rows = status.preview_rows('path', leaf, 45, 16)
            self.assertIn('大小  1 B', plain(''.join(rows)))
            self.assertNotIn('|', ''.join(rows))
            self.assertNotIn('#[bold]', ''.join(rows))
            for row in rows:
                self.assertLessEqual(status.width(plain(row)), 39)

    def test_directory_preview_uses_available_width(self):
        with tempfile.TemporaryDirectory() as directory:
            leaf = Path(directory) / ('目录' * 16 + 'target')
            leaf.mkdir()
            wide = status.preview_rows('path', leaf, status.width(str(leaf)) + 12, 16)
            self.assertEqual(plain(wide[1]), '路径  ' + str(leaf))
            narrow = status.preview_rows('path', leaf, 45, 16)
            self.assertTrue(plain(narrow[1]).endswith('target'))
            self.assertLessEqual(status.width(plain(narrow[1])), 39)

    def test_git_counts(self):
        output = ('# branch.head main\n# branch.ab +2 -1\n'
                  '1 MM file\n1 .D deleted\n1 D. staged-delete\n2 R. rename\nu UU conflict\n? new\n')
        with patch.object(status, 'git_metadata', return_value=Path('.git')), \
                patch.object(status.shutil, 'which', return_value='git'), \
                patch.object(status.subprocess, 'run') as run, \
                patch.object(status, 'telemetry', return_value=([], [])):
            run.return_value.returncode = 0
            run.return_value.stdout = output
            self.assertIn(' main =1 −2 !1 +2 ?1 ⇡2 ⇣1', plain(status.render('/tmp', 237, '/')))
            run.return_value.stdout = '# branch.head main\n# branch.ab +0 -0\n'
            self.assertIn(' main ✓', plain(status.render('/tmp', 237, '/')))

    def test_git_provider_tracks_active_branch(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)

            def git(*args):
                subprocess.run(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                                '-c', 'commit.gpgsign=false', *args], cwd=repo, check=True,
                               stdout=subprocess.DEVNULL)

            git('init', '-b', 'main')
            git('commit', '--allow-empty', '-m', 'base')
            git('remote', 'add', 'origin', 'https://github.com/org/repo.git')
            git('remote', 'add', 'work', 'git@gitlab.example.org:org/repo.git')
            self.assertEqual(status.git_status(repo), ('main', '', ''))
            for name, icon in [('origin', ''), ('work', '')]:
                git('update-ref', f'refs/remotes/{name}/main', 'HEAD')
                git('branch', '--set-upstream-to', f'{name}/main')
                self.assertEqual(status.git_status(repo), ('main', '', icon))
                with patch.object(status, 'telemetry', return_value=([], [])):
                    self.assertIn(' main ✓ ' + icon, plain(status.render(directory, 180, '/')))
            git('remote', 'set-url', 'work', 'https://example.org/github/repo.git')
            self.assertEqual(status.git_status(repo), ('main', '', ''))

    def test_shared_git_rechecks_config_and_expires_slow_repos(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(status, '_shared', True), \
                patch.object(status, '_repositories', {}), patch.object(status, 'git_status') as git, \
                patch.object(status.time, 'monotonic') as clock:
            root = Path(directory)
            (root / '.git').mkdir()
            clock.side_effect = [10, 10.4, 11, 12, 12.4, 17, 17.4]
            git.side_effect = ['first', 'updated', 'expired']
            self.assertEqual(status.sampled_git(root, root), 'first')
            self.assertEqual(status.sampled_git(root / 'subdir', root), 'first')
            (root / '.git/config').touch()
            self.assertEqual(status.sampled_git(root, root), 'updated')
            self.assertEqual(status.sampled_git(root, root), 'expired')

    def test_status_only_requests_last_fourteen_visible_rows(self):
        rows = '$0:@1.%1 101 node 55\n'
        with patch.object(status.subprocess, 'check_output', side_effect=[rows, 'esc to interrupt']) as call, \
                patch.object(status, 'foreground_processes', return_value=[102]), \
                patch.object(status, 'cli_at_pid', return_value='codex'):
            self.assertEqual(status.codex_counts(), (1, 1, 0))
            self.assertEqual(call.call_args.args[0][-4:], ['-S', '41', '-t', '%1'])

    def test_gpu_driver_backoff(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, XDG_CACHE_HOME=directory), \
                patch.object(status.time, 'monotonic', side_effect=[10, 11, 12]), \
                patch.object(status.time, 'sleep'), patch.object(status, 'amd_usage', return_value=21), \
                patch.object(status, 'gpu_usage', return_value=None) as probe:
            for _ in range(3):
                self.assertEqual(status.telemetry()[1][-1], 21)
            probe.assert_called_once()

    def test_poll_cache_observes_wal_and_read_state(self):
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as directory, patch.object(status, '_shared', True), \
                patch.object(status, '_last_poll', None):
            home = Path(directory)
            data = Mock()
            data.latest.return_value = home / 'threads.sqlite'
            for change in (None, 'threads.sqlite-wal', 'codex-sessions.sqlite'):
                if change:
                    (home / change).touch()
                status.poll_tasks(data, home, home)
                status.poll_tasks(data, home, home)
            self.assertEqual(data.poll.call_count, 3)

    def test_git_label_width(self):
        self.assertEqual(status.git_label('main', '!2 +12 ⇡3', 13), ' main !2…')
        self.assertEqual(status.git_label('main', '!2 ⇡3', 12, ''), ' main !2 ⇡3')
        for limit in range(8, 29):
            label = status.git_label('分支/feature', '=1 −2 !2 +12 ?3 ⇡2 ⇣1', limit)
            self.assertLessEqual(status.width(label), limit)
            self.assertNotRegex(label, r'[=−!?+⇡⇣](?![0-9])')

    def test_graph_reclaims_percentage_padding(self):
        for gpu in (False, True):
            for pct in (0, 9, 10, 99, 100, 99, 9):
                plain, styles = status.sparkline(list(range(20)) + [pct], gpu)
                self.assertEqual(len(plain.rstrip()), 12 - len(f'{pct}%'))
                self.assertEqual(status.width(plain + f'{pct}%'), 13)
                self.assertEqual(re.sub(r'#\[[^]]*\]', '', styles), plain)
                self.assertTrue(plain.endswith(' ') and not plain.endswith('  '))

    def test_gpu_uses_busiest_valid_device(self):
        with patch.object(status.subprocess, 'check_output', return_value='N/A\n28\n99\n101\n'):
            self.assertEqual(status.gpu_usage(), 99)
        with patch.object(status.subprocess, 'check_output', side_effect=FileNotFoundError):
            self.assertIsNone(status.gpu_usage())


if __name__ == '__main__':
    unittest.main()
