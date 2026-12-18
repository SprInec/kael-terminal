import importlib.util
import os
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / 'config/tmux/status.py'
spec = importlib.util.spec_from_file_location('kael_status', path)
status = importlib.util.module_from_spec(spec)
spec.loader.exec_module(status)


class StatusTest(unittest.TestCase):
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
                    patch.object(status, 'git_status', return_value=('分支', '')):
                text = status.render('/tmp', columns, '/', 'kael', 'b1e969')
            return re.sub(r'#\[[^]]*\]', '', text)
        self.assertIn('GPU ·········⢀ 0%', output(237, [0]))
        self.assertNotIn('GPU', output(237, []))
        self.assertIn('CPU ······⢀⣿ 100%', output(237, []))
        self.assertNotRegex(output(105, [0]), r'[\u2800-\u28ff]')
        for columns in (30, 60, 90, 110, 128, 150, 160, 205, 237):
            self.assertLessEqual(status.width(output(columns, [0])), columns - 12)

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
