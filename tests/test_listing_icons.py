"""The terminal uses fitted aliases instead of changing the original text."""
import json
from pathlib import Path
import re
import unittest

try:
    from fontTools.ttLib import TTFont
except ImportError:
    TTFont = None

ROOT = Path(__file__).resolve().parents[1]
BLINK = ROOT / "config/nvim/lua/kael/blink-icons.json"
ICONS = ROOT / "config/tabby/plugins/local/tabby-tmux-capsule-alignment/eza-icons.json"


class ListingIcons(unittest.TestCase):
    def test_shared_yazi_aliases(self):
        yazi = ROOT / "config/yazi/plugins/kael-yazi-icons.yazi/main.lua"
        aliases = dict(re.findall(r'\["(.)"\] = "(.)"', yazi.read_text()))
        icons = json.loads(ICONS.read_text())
        self.assertNotIn("", icons)  # Python is already the reference size.
        for glyph in "󰂺":
            self.assertEqual(icons[glyph], aliases[glyph])
        for glyph in aliases.keys() & icons.keys():
            self.assertEqual(icons[glyph], aliases[glyph])

    def test_blink_completion_aliases(self):
        icons = json.loads(BLINK.read_text())
        for glyph in "󰊕󰀫󱄽":
            self.assertEqual(len(icons[glyph]), 1)
        eza = json.loads(ICONS.read_text())
        for glyph in icons.keys() & eza.keys():
            self.assertEqual(icons[glyph], eza[glyph])

    @unittest.skipUnless(TTFont, "fontTools required for font geometry")
    def test_listing_glyphs_match_reference(self):
        icons = json.loads(ICONS.read_text())
        icons.update(json.loads(BLINK.read_text()))
        for weight in ("Regular", "Bold"):
            with TTFont(ROOT / f"fonts/StarshipPromptIcons/StarshipPromptIcons-{weight}.ttf") as font:
                cmap = font.getBestCmap()
                painted = {r.BaseGlyph for r in font["COLR"].table.BaseGlyphList.BaseGlyphPaintRecord}
                reference = font["glyf"][cmap[0xE606]]
                for original, alias in icons.items():
                    name = cmap[ord(alias)]
                    glyph = font["glyf"][name]
                    self.assertEqual(font["hmtx"][name][0], font["hmtx"][cmap[0xE606]][0])
                    self.assertAlmostEqual(glyph.xMin + glyph.xMax, reference.xMin + reference.xMax, delta=8)
                    self.assertAlmostEqual(glyph.yMin + glyph.yMax, reference.yMin + reference.yMax, delta=8)
                    self.assertAlmostEqual(max(
                        (glyph.xMax - glyph.xMin) / (reference.xMax - reference.xMin),
                        (glyph.yMax - glyph.yMin) / (reference.yMax - reference.yMin),
                    ), 1, delta=0.01)
                    if cmap.get(ord(original)) in painted:
                        self.assertIn(name, painted)
