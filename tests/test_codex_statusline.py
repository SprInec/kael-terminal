import json
from pathlib import Path
import runpy
import unittest


class CodexStatuslineTests(unittest.TestCase):
    def test_badges_inherit_background(self):
        provider = runpy.run_path(str(Path(__file__).resolve().parents[1] / "config/codex/ada-statusline.py"))
        for state in ({}, {"thread": {"model": {"display_name": "Codex", "reasoning_level": "high"},
                                     "usage": {"context": {"used_percentage": 97}}}}):
            payload = provider["respond"]("resources/read", {
                "uri": provider["URI"], "_meta": {"com.openai/codex-statusline-state": state},
            })["contents"][0]["text"]
            self.assertNotIn('"background"', payload)
            self.assertIn('"color"', payload)
            self.assertEqual(len(json.loads(payload)["children"]), 4)
