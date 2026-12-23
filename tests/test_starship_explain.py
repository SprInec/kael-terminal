import runpy
import unittest
from pathlib import Path


helper = runpy.run_path(str(Path(__file__).resolve().parents[1] / "config/starship/git-host.py"))


class GitLegendTest(unittest.TestCase):
    def render(self, value):
        return "\n".join(helper["legend"](value, False))

    def test_clean(self):
        self.assertEqual(self.render(""), "")
        self.assertEqual(self.render("").split(), ["远端", "│", "", "GitHub"])

    def test_only_visible_symbols(self):
        self.assertEqual(self.render("[!] ").split(),
                         ["文件", "│", "!", "未暂存", "远端", "│", "", "GitLab"])
        self.assertEqual(self.render("[+?]").split(),
                         ["文件", "│", "+", "已暂存", "?", "未跟踪"])

    def test_actual_counts(self):
        self.assertIn("领先 12 个提交", self.render("[⇡ 12]"))
        self.assertIn("落后 3 个提交", self.render("[⇣ 3]"))
        self.assertIn("分叉，领先 4，落后 7 个提交", self.render("[$⇕⇡ 4⇣ 7]"))
