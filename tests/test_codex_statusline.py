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

    def test_stable_meter_widths_thresholds_and_tips(self):
        p = runpy.run_path(str(Path(__file__).resolve().parents[1] / "config/codex/ada-statusline.py"))
        for label, accent in [("Wk", p["WEEKLY"]), ("Ctx", p["CONTEXT"])]:
            for n in (None, 0, 1, 5, 9, 10, 11, 25, 26, 72, 99, 100):
                spans = p["meter"](label, n, accent)
                value = "".join(span["children"][0] for span in spans)
                self.assertEqual(p["cell_width"](value), len(label) + 11)
                if not n:
                    self.assertIn("─────", value)
                    continue
                color = p["CRITICAL"] if n <= 10 else p["LOW"] if n <= 25 else accent
                self.assertEqual(spans[-1]["props"]["color"], color)
                self.assertEqual(spans[-3]["props"]["color"], p["METER_GRADIENTS"][color][-1])

    def test_version_highlight_keeps_effort_and_fast_icon(self):
        p = runpy.run_path(str(Path(__file__).resolve().parents[1] / "config/codex/ada-statusline.py"))
        spans = p["model_badge"]("GPT-6.3-Astra", "medium", "fast")["children"][0]["children"]
        value = "".join(s["children"][0] for s in spans).replace(p["WORD_JOINER"], "")
        self.assertEqual(value, p["FAST_ICON"] + "\xa0GPT-6.3-Astra·med")
        self.assertEqual(spans[5]["props"]["weight"], "bold")
        self.assertEqual(spans[1]["props"]["weight"], "normal")
        self.assertEqual(spans[6]["props"]["color"], p["MODEL_GOLD"][1])
        self.assertEqual(spans[-1]["props"]["color"], p["EFFORT_STYLES"]["medium"][1][-1])
        self.assertEqual(len(list(p["gradient_spans"]("e\u0301", p["MODEL_GOLD"], peak=0.5))), 1)
