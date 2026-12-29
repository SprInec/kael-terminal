import os
import shutil
import subprocess
import sys
from pathlib import Path
from queue import Queue
from tempfile import TemporaryDirectory
from threading import Event
from unittest import TestCase
from unittest.mock import patch

with patch.object(sys, 'path', [str(Path(__file__).resolve().parents[1] / 'config/tmux'), *sys.path]):
    import usage


class UsageTests(TestCase):
    def test_program_totals_prefer_pss_and_label_estimates(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for pid in ('1', '2', '3'):
                task = root / pid
                task.mkdir()
                (task / 'comm').write_text('worker\n')
                (task / 'status').write_text('VmRSS: 100 kB\n')
                if pid != '3':
                    (task / 'smaps_rollup').write_text('Pss: 40 kB\n')
            items, note = usage.memory_items(root)
            self.assertEqual(len(items), 1)
            self.assertEqual(items[0].size, 180 * 1024)
            self.assertEqual(len(items[0].target), 3)
            self.assertIn('1 个进程按 RSS', note)

    def test_rss_preview_and_final_identity(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            pid = root / '123'
            pid.mkdir()
            (pid / 'stat').write_text('123 (some ) name) S ' + '0 ' * 18 + '42 0 10\n')
            (pid / 'exe').symlink_to('/opt/bin/worker')
            (pid / 'smaps_rollup').write_text('SwapPss: 99 kB\nPss: 7 kB\n')
            queue = Queue()
            items, note = usage.memory_items(root, output=queue)
            preview = queue.get_nowait()
            self.assertFalse(preview.note)
            self.assertEqual(preview.items[0].size, 10 * os.sysconf('SC_PAGE_SIZE'))
            self.assertEqual(preview.items[0].target[0].detail, '≈RSS')
            self.assertEqual(items[0].name, 'worker')
            self.assertEqual(items[0].size, 7 * 1024)
            process = items[0].target[0]
            self.assertEqual(process.identity, usage.actions.Process(123, 42, '/opt/bin/worker'))
            self.assertEqual(process.name, 'PID 123  some ) name')
            self.assertIn('PSS', note)

    def test_parallel_memory_and_cancellation(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for n in range(20):
                pid = root / str(n)
                pid.mkdir()
                (pid / 'stat').write_text(f'{n} (worker) S ' + '0 ' * 20 + '65536\n')
                (pid / 'smaps_rollup').write_text(f'Pss: {n + 1} kB\n')
            items, _ = usage.memory_items(root)
            self.assertEqual(items[0].size, 210 * 1024)
            stop = Event()
            stop.set()
            self.assertEqual(usage.memory_items(root, stop), ([], ''))

    def test_parallel_disk_matches_du(self):
        compiler = shutil.which('gcc') or shutil.which('cc')
        if not compiler or not sys.platform.startswith('linux'):
            self.skipTest('Linux and OpenMP required')
        with TemporaryDirectory() as tmp:
            helper = Path(tmp) / 'usage-disk'
            source = Path(usage.__file__).with_name('usage_disk.c')
            subprocess.run([compiler, '-O2', '-fopenmp', source, '-o', helper], check=True)
            root = Path(tmp) / 'tree'
            root.mkdir()
            data = root / 'a\tb\nc'
            data.write_bytes(b'x' * 8192)
            (root / 'loop').symlink_to(root)
            (root / '.hidden').touch()
            for i in range(16):
                folder = root / str(i)
                nested = folder / 'inner'
                nested.mkdir(parents=True)
                file = nested / 'file'
                file.write_bytes(b'abc')
                (folder / 'alias').hardlink_to(file)

            def collect(binary):
                output = Queue()
                with patch.object(usage, 'DISK_HELPER', binary):
                    self.assertIn('完成', usage.disk_items(root, output, Event()))
                return {row.name: row for batch in output.queue for row in batch}

            reference = collect(Path('/bin/false'))
            with patch.object(usage.os, 'lstat', side_effect=AssertionError('extra stat')):
                rows = collect(helper)
            self.assertEqual(rows.keys(), reference.keys())
            for name, row in rows.items():
                expected = reference[name]
                self.assertEqual((row.size, row.target, row.identity, row.detail),
                                 (expected.size, expected.target, expected.identity, expected.detail))
            (root / '1' / 'shared').hardlink_to(root / '2' / 'inner' / 'file')
            self.assertEqual(sum(r.size for r in collect(helper).values()),
                             sum(r.size for r in collect(Path('/missing')).values()))

    def test_disk_counts_blocks_once_without_following_links(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            nested = root / 'nested'
            nested.mkdir()
            data = nested / 'data'
            data.write_bytes(b'x' * 8192)
            (nested / 'copy').hardlink_to(data)
            (root / 'loop').symlink_to(root)
            (root / 'a\nb').touch()
            output = Queue()
            self.assertIn('完成', usage.disk_items(root, output, Event()))
            rows = {}
            while not output.empty():
                rows.update((item.name, item) for item in output.get())
            self.assertEqual(set(rows), {'nested', 'loop', 'a\nb'})
            self.assertEqual(rows['nested'].size, (nested.stat().st_blocks + data.stat().st_blocks) * 512)
            self.assertIsNone(rows['loop'].target)

    def test_treemap_area_and_hits(self):
        items = [usage.Item(str(n), n, '') for n in (50, 30, 20)]
        tiles = usage.treemap(items, 100, 100, 20)
        self.assertEqual([t.w * t.h for t in tiles], [1000, 600, 400])
        for tile in tiles:
            self.assertTrue(tile.contains(tile.x, tile.y))
            self.assertFalse(tile.contains(tile.x + tile.w, tile.y))
            self.assertFalse(tile.contains(tile.x, tile.y + tile.h))

    def test_treemap_resizes_and_groups_small_entries(self):
        items = [usage.Item('large', 800, '')] + [usage.Item('small', 1, '')] * 200
        for width, height in ((42, 4), (150, 26), (1, 1), (1, 35)):
            tiles = usage.treemap(items, 1000, width, height)
            self.assertEqual(tiles[-1].rank, -1)
            self.assertEqual(sum(t.w * t.h for t in tiles), width * height)
            for y in range(height):
                for x in range(width):
                    self.assertEqual(sum(t.contains(x, y) for t in tiles), 1)
        self.assertEqual(usage.treemap([], 0, 80, 15), [])
        self.assertEqual(usage.treemap(items, 1000, 80, 0), [])

    def test_compact_labels_preserve_units_and_extensions(self):
        self.assertEqual(usage.tile_labels('备份文件.zip', 2048, 8192, 9, 3),
                         ['备份….zip', '2.0 KiB', '25.0%'])
        self.assertEqual(usage.tile_labels('Downloads', 10, 1000, 3, 2), ['1%'])
        for width in range(1, 32):
            for height in range(1, 5):
                lines = usage.tile_labels('文档 archive.tar.gz', 48, 120000, width, height)
                self.assertLessEqual(len(lines), height)
                self.assertTrue(all(usage.cells(line) <= width for line in lines))
                self.assertTrue(all(line.endswith('%') or line.endswith(' B') for line in lines[1:]))

    def test_selection_does_not_add_tile_edges_or_reverse_backgrounds(self):
        from unittest.mock import Mock
        win = Mock()
        items = [usage.Item('home', 80, '目录'), usage.Item('tmp', 20, '目录')]
        tiles = usage.treemap(items, 100, 100, 15)
        styles = [[usage.Style(n, n + 1, 0) for n in (1, 3, 5)] for _ in range(3)]
        for selected in (0, 1):
            win.reset_mock()
            usage.paint_map(win, styles, 0, tiles, items, selected, 100, hovered=1)
            dots = []
            for call in win.addstr.call_args_list:
                y, x, text, attr = call.args
                tile = next(t for t in tiles if t.contains(x - 2, y))
                style = styles[tile.rank][2 if tile.rank == selected else tile.rank]
                self.assertIn(attr & ~usage.curses.A_BOLD, (style.title, style.accent))
                self.assertFalse(set(text) & set('┏┓┗┛━┃▔▁▏▌'))
                if text == '●':
                    dots.append(tile.rank)
            self.assertEqual(dots, [selected])

    def test_hover_only_writes_changed_tiles_and_detail(self):
        from unittest.mock import Mock
        win = Mock()
        win.getmaxyx.return_value = (34, 104)
        items = [usage.Item(name, 25, '') for name in ('one', 'two', 'three', 'four')]
        tiles = usage.treemap(items, 100, 100, 12)
        styles = [[usage.Style(n, n + 1, 0) for n in (1, 3, 5)] for _ in range(5)]
        usage.redraw_hover(win, styles, 20, tiles, items, 0, 100, 1, 2)
        written = set()
        for call in win.addstr.call_args_list:
            y, x, text, *_ = call.args
            if y == 32:
                continue
            written.add(next(t.rank for t in tiles if t.contains(x - 2, y - 20)))
        self.assertEqual(written, {1, 2})
        self.assertIn('three', win.addstr.call_args.args[2])
        win.erase.assert_not_called()
        win.refresh.assert_called_once()

    def test_selection_keeps_clicked_row_stable(self):
        self.assertEqual(usage.list_start(8, 10, 100), 0)
        self.assertEqual(usage.list_start(10, 10, 100), 1)
        self.assertEqual(usage.list_start(50, 10, 100, 48), 48)
        self.assertEqual(usage.list_start(3, 10, 5, 48), 0)

    def test_signal_checks_identity_and_only_signals_test_child(self):
        import signal
        from dataclasses import replace
        if not hasattr(os, 'pidfd_open') or not hasattr(signal, 'pidfd_send_signal'):
            self.skipTest('Linux pidfd support needed')
        actions = usage.actions
        with self.assertRaises(ValueError):
            actions.signal_process(actions.process_identity(Path('/proc') / str(os.getpid())), False)
        for force in (False, True):
            with subprocess.Popen(['sleep', '10']) as child:
                try:
                    identity = actions.process_identity(Path('/proc') / str(child.pid))
                    with self.assertRaises(ValueError):
                        actions.signal_process(replace(identity, started=-1), force)
                    self.assertIsNone(child.poll())
                    actions.signal_process(identity, force)
                    self.assertEqual(child.wait(timeout=2), -signal.SIGKILL if force else -signal.SIGTERM)
                finally:
                    if child.poll() is None:
                        child.terminate()

    def test_trash_stale_file_directory_and_symlink(self):
        if not shutil.which('gio'):
            self.skipTest('gio not installed')
        actions = usage.actions
        with TemporaryDirectory() as tmp, patch.dict(os.environ, HOME=tmp, XDG_DATA_HOME=tmp + '/data'):
            root = Path(tmp).resolve()
            folder = root / 'folder'
            folder.mkdir()
            target = root / 'target'
            target.write_text('test')
            stale = actions.file_identity(target.lstat())
            target.rename(folder / 'original')
            target.write_text('replacement')
            with self.assertRaises(ValueError):
                actions.trash(target, stale)
            with self.assertRaises(ValueError):
                actions.trash(root, actions.file_identity(root.lstat()))
            link = root / 'link'
            link.symlink_to(target)
            actions.trash(link, actions.file_identity(link.lstat()))
            self.assertEqual(target.read_text(), 'replacement')
            for item in (folder, target):
                actions.trash(item, actions.file_identity(item.lstat()))
                self.assertFalse(item.exists())
            self.assertEqual((root / 'data/Trash/files/folder/original').read_text(), 'test')
            self.assertEqual((root / 'data/Trash/files/target').read_text(), 'replacement')
