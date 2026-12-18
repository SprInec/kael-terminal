#!/usr/bin/env python3
"""Build scalable prompt and status glyphs for the terminal icon font."""

import argparse
from pathlib import Path

from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "fonts/StarshipPromptIcons"
NERD_FONT = ROOT / "fonts/SauceCodeProNF"
LIGHTNING = 0xF0E7
ULTRAFAST_LIGHTNING = 0xF0241
GPU = 0xF08AE
CENTER_X = 300
CENTER_Y = 320
TARGETS = {
    LIGHTNING: (700, 860),
    ULTRAFAST_LIGHTNING: (540, 860),
    GPU: (720, 480),
}


def fit_outline(source_font, source_name, target_font, target_name, width, height):
    source_table = source_font["glyf"]
    source = source_table[source_name]
    scale_x = width / (source.xMax - source.xMin)
    scale_y = height / (source.yMax - source.yMin)
    translate_x = CENTER_X - scale_x * (source.xMin + source.xMax) / 2
    translate_y = CENTER_Y - scale_y * (source.yMin + source.yMax) / 2
    pen = TTGlyphPen(None)
    source.draw(TransformPen(pen, (scale_x, 0, 0, scale_y, translate_x, translate_y)), source_table)
    glyph = pen.glyph()
    glyph.recalcBounds(target_font["glyf"])
    target_font["glyf"][target_name] = glyph
    target_font["hmtx"][target_name] = (600, glyph.xMin)


def build(source, output, style):
    nerd_path = NERD_FONT / f"SauceCodeProNerdFontMono-{style}.ttf"
    with TTFont(source, recalcTimestamp=False) as font, TTFont(nerd_path) as nerd:
        cmap = font.getBestCmap()
        nerd_cmap = nerd.getBestCmap()
        for codepoint, size in TARGETS.items():
            name = cmap.get(codepoint)
            if name is None:
                name = f"uni{codepoint:04X}" if codepoint <= 0xFFFF else f"u{codepoint:05X}"
                font.setGlyphOrder([*font.getGlyphOrder(), name])
                for table in font["cmap"].tables:
                    if table.isUnicode() and (table.format == 12 or (table.format == 4 and codepoint <= 0xFFFF)):
                        table.cmap[codepoint] = name
            fit_outline(nerd, nerd_cmap[codepoint], font, name, *size)

        # A fixed-size sbix strike makes the entire font render poorly at normal
        # terminal sizes. The rebuilt symbols use tintable outlines instead.
        if "sbix" in font:
            del font["sbix"]
        for record in font["name"].names:
            if record.nameID == 0:
                text = record.toUnicode()
                record.string = text.replace("\nTerminal artwork by Icons8 (https://icons8.com).", "")
        font.save(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output_directory", type=Path)
    output = parser.parse_args().output_directory
    if output.resolve() == SOURCE:
        parser.error("choose an output directory outside the bundled font directory")
    output.mkdir(parents=True, exist_ok=True)
    for style in ("Regular", "Bold"):
        name = f"StarshipPromptIcons-{style}.ttf"
        build(SOURCE / name, output / name, style)


if __name__ == "__main__":
    main()
