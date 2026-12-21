import importlib.util
from pathlib import Path
import re
from unittest import TestCase
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / 'config/tmux/monitor.py'
spec = importlib.util.spec_from_file_location('monitor', path)
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)


class MonitorTests(TestCase):
    devices = [['0', 'A', 'GPU A', '0', '0', '1024', '50', '[N/A]'],
               ['1', 'B', 'GPU B', '75', '768', '1024', '60', '220']]
    tasks = [['B', '123', '/opt/python', '512']]

    def test_nvidia_processes_use_uuid(self):
        with patch.object(monitor, 'nvidia', side_effect=[self.devices, self.tasks]), patch.object(Path, 'glob', return_value=[]):
            a, b = monitor.gpu_samples()
        self.assertIsNone(a.power)
        self.assertEqual(b.power, 220)
        self.assertEqual(b.memory, 75)
        self.assertFalse(a.jobs)
        self.assertEqual(b.jobs, [('123', 'python', 512, None)])
        view = monitor.Dashboard('gpu')
        view.update([a, b], '')
        self.assertEqual(view.selected, 'B')
        view.switch(1)
        view.update([b, a], '')
        self.assertEqual(view.selected, 'A')
        self.assertEqual(list(view.history['B'][0]), [75, 75])

    def test_preview_skips_process_scan_and_escapes_device_name(self):
        devices = [self.devices[0], ['1', 'B', '#(id)|#[fg=blue]', '99', '5', '1024', '30', '80']]
        with patch.object(monitor, 'nvidia', return_value=devices) as query:
            rows = monitor.hover('gpu', 120)
        query.assert_called_once()
        self.assertEqual(len(rows), 6)
        plain = [re.sub(r'#\[[^]]*\]', '', row) for row in rows]
        self.assertIn('99.0%', plain[0])
        self.assertNotRegex(''.join(plain), '[#|]')
        self.assertTrue(all(monitor.cells(row) <= 40 for row in plain))

    def test_unavailable_sensors(self):
        with patch.object(monitor, 'nvidia', return_value=None), patch.object(Path, 'glob', return_value=[]):
            self.assertEqual(monitor.gpu_samples(), [])
            self.assertEqual(monitor.energy(), {})
        self.assertEqual(monitor.clipped('CPU 核心', 6), 'CPU 核')
        self.assertEqual(monitor.clean('train\033\n'), 'train')
        self.assertEqual(monitor.number('NaN'), '—')

    def test_layout_and_scroll(self):
        d = monitor.Reading('cpu', 'CPU  ·  16 逻辑核', 71, 12000, 32000, 55, None,
                            [(str(i), '长名称' * 30, 80, 12.3) for i in range(40)], (85,) * 16)
        view = monitor.Dashboard('cpu')
        view.update([d], '')
        for width, height in [(32, 8), (40, 10), (80, 18), (125, 25)]:
            for offset in (0, 999):
                view.offset = offset
                def check(y, x, text, colour):
                    self.assertIn(y, range(height))
                    self.assertLessEqual(x + monitor.cells(text), width - 1, text)
                view.draw(check, width, height, view.opened + 1)
                self.assertLess(view.offset, 999)

    def test_individual_core_values_and_paging(self):
        for count in (1, 16, 32, 64, 128):
            loads = tuple(i % 101 for i in range(count))
            for width in (16, 28, 40, 60):
                grid = monitor.core_grid(loads, width, compact=True)
                pages = (len(grid) + 7) // 8
                values = []
                for page in range(pages):
                    lines, _ = monitor.hover_cores(loads, width, 8, page * 3)
                    for line in lines:
                        plain = re.sub(r'#\[[^]]*\]', '', line)
                        self.assertLessEqual(monitor.cells(plain), width)
                        values.extend((int(i), int(p)) for i, p in re.findall(
                            r'(\d+) [▰▱]+ +(\d+)%', plain))
                self.assertEqual(values, list(enumerate(loads)))
        self.assertEqual(len(monitor.core_grid((0,) * 16, 60, compact=True)), 4)

    def test_separate_history_per_logical_core(self):
        rows = monitor.core_grid((0, 100), 80, history=[(100, 0), (0, 100)])
        samples = [(text, role) for row in rows for _, text, role in row if text in ('█', '▁')]
        high = monitor.heat_role(100)
        self.assertEqual(samples, [('█', high), ('█', high)])

    def test_heat_scales_and_missing_values(self):
        for stops in (monitor.LOAD_STOPS, monitor.TEMP_STOPS):
            for value, colour in zip(stops, monitor.HEAT_RAMP):
                self.assertEqual(monitor.heat_colour(value, stops), colour)
        self.assertEqual(monitor.heat_colour(-1), monitor.HEAT_RAMP[0])
        self.assertEqual(monitor.heat_colour(130), monitor.HEAT_RAMP[-1])
        self.assertNotIn(monitor.heat_colour(None), monitor.HEAT_RAMP)
        self.assertNotIn(monitor.heat_colour(37), monitor.HEAT_RAMP)
        self.assertNotEqual(monitor.heat_colour(60), monitor.heat_colour(60, monitor.TEMP_STOPS))

    def test_heat_history_bars_and_core_colours(self):
        d = monitor.Reading('cpu', 'CPU', 100, 8, 10, 90, None, [], (0, 50, 100))
        lines = monitor.hover_rows(d, [0, 50, 100], 60)
        for v in (0, 50, 100):
            if v > 0:
                self.assertIn(monitor.heat_colour(v), lines[0])
            self.assertIn(monitor.heat_colour(v), lines[5])
        self.assertIn(monitor.heat_colour(90, monitor.TEMP_STOPS), lines[2])
        self.assertIn(monitor.heat_colour(80), lines[1])
        self.assertNotIn(monitor.heat_colour(100), lines[1])
        for value in (None, 0, 1, 25, 99, 100):
            bar = re.sub(r'#\[[^]]*\]', '', monitor.heat_bar(value, 20))
            self.assertEqual(len(bar), 20)
        self.assertTrue(all(c in lines[-1] for c in monitor.HEAT_RAMP))

    def test_empty_bar_outlines_are_separate_from_grid_and_missing_values(self):
        empty = monitor.tint('▱', monitor.HOVER_EMPTY_BAR)
        self.assertIn(empty, monitor.heat_bar(50, 2))
        self.assertIn(empty, monitor.hover_cores([80], 15, 1, 0)[0][0])
        self.assertEqual(list(monitor.meter(0, 0, 2)), [(0, '▱▱', monitor.EMPTY_BAR)])
        self.assertEqual(list(monitor.meter(0, None, 2)), [(0, '  ', monitor.EDGE)])
        self.assertLess(monitor.PALETTE[monitor.EMPTY_BAR], monitor.PALETTE[monitor.EDGE])

    def test_detail_heat_thresholds_and_bars(self):
        for stops in (monitor.LOAD_STOPS, monitor.TEMP_STOPS):
            self.assertEqual([monitor.heat_role(v, stops) for v in stops],
                             list(range(monitor.HEAT_BASE, len(monitor.PALETTE), 2)))
        self.assertEqual(monitor.heat_role(None), monitor.DIM)
        self.assertEqual(monitor.heat_role(350), monitor.heat_role(100))
        for percent in (None, 0, 0.1, 24, 50, 90, 100, 350):
            runs = list(monitor.meter(4, percent, 20))
            self.assertEqual(sum(len(text) for _, text, _ in runs), 20)
            active = [role for _, text, role in runs if text == '▰']
            self.assertEqual(active, sorted(active))
            if percent:
                self.assertEqual(active[-1], monitor.heat_role(percent))

    def test_graph_gaps_stay_empty(self):
        self.assertEqual(list(monitor.graph([], 50, 3)), [[], [], []])
        self.assertFalse(any('·' in text for row in monitor.core_grid((5,), 40, history=[(5,)])
                             for _, text, _ in row))
        for kind in ('cpu', 'gpu'):
            d = monitor.Reading(kind, kind.upper(), 0, 0, 100, None, None, [], (0,))
            self.assertTrue(monitor.hover_rows(d, [0], 40)[0].endswith(' ' * 20))
        self.assertEqual(list(monitor.graph([0, 0, None], 3, 1)), [[]])
        self.assertEqual(list(monitor.graph([0.1], 1, 1)), [[(0, '▁', monitor.heat_role(0.1))]])

    def test_detail_graph_uses_history_and_ignores_missing_samples(self):
        graph = list(monitor.graph([0, None, 50, 100, 100], 5, 4))
        self.assertEqual(graph[0], [(3, '██', monitor.heat_role(100))])
        self.assertEqual(graph[-1], [(2, '█', monitor.heat_role(50)),
                                     (3, '██', monitor.heat_role(100))])

    def test_detail_heat_in_wide_and_compact_views(self):
        d = monitor.Reading('B', 'GPU', 90, 25, 100, 60, 170, [('45', 'train', 20, None)])
        view = monitor.Dashboard('gpu')
        view.update([d], '')
        for w in (42, 100):
            painted = {}
            view.draw(lambda y, x, text, tone: painted.update({text: tone}), w, 20, view.opened + 1)
            for text, role in [('90.0%', monitor.heat_role(90)), ('25.0%', monitor.heat_role(25)),
                               ('60.0°C', monitor.heat_role(60, monitor.TEMP_STOPS))]:
                self.assertEqual(painted[text], role)
            self.assertEqual(painted['    20.0 MiB'], monitor.heat_role(20))
