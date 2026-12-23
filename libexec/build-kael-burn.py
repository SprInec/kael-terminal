#!/usr/bin/env python3
"""Bake dot ignition times, colors and smoke with terminaltexteffects==0.15.0."""
import random
import re
import runpy
from pathlib import Path

from terminaltexteffects.effects.effect_burn import Burn

target = Path(__file__).resolve().parents[1] / "bin/kael_ui.py"
module = runpy.run_path(str(target))
logo = module["LOGO"]
bits = ((1, 8), (2, 16), (4, 32), (64, 128))
raster = ["".join("#" if char != " " and ord(char) & bit else " "
                  for char in line for bit in pair) for line in logo for pair in bits]
width = len(raster[0])
random.seed(42)
effect = Burn("\n".join(raster))
effect.terminal_config.canvas_height = len(raster) + 4
effect.terminal_config.canvas_width = width
effect.terminal_config.frame_rate = 0
iterator = iter(effect)
# Allow the fire front to travel across the small canvas before it cools.
order = iterator.algo.char_link_order
blank = next(c for c in order if c.input_symbol == " ")
order[:] = [item for c in order for item in (c, blank)]
scene = iterator.pending_chars[0].animation.query_scene("burn")
ramp = [f.character_visual.colors.fg_color.rgb_color for f in scene.frames]
assert all(f.duration == 4 for f in scene.frames)
starts = [[-1] * width for _ in raster]
smoke = {}
for tick, frame in enumerate(iterator):
    rows = frame.splitlines()
    for y, line in enumerate(rows[4:]):
        for x, (color, symbol, _) in enumerate(re.findall(r"\x1b\[38;2;([0-9;]+)m(.)\x1b\[0m|( )", line)):
            if color == "255;255;255" and symbol == "'":
                starts[y][x] = tick if starts[y][x] == -1 else starts[y][x]
    if tick % 4 == 0:
        dots = [0] * (width // 2)
        for y, line in enumerate(rows[:4]):
            for x, char in enumerate(re.sub(r"\x1b\[[0-9;]*m", "", line)):
                if char != " ":
                    dots[x // 2] |= bits[y][x % 2]
        if any(dots):
            smoke[tick // 4] = "".join(chr(0x2800 + d) if d else " " for d in dots).rstrip()
assert all((t >= 0) == (c == "#") for row, line in zip(starts, raster) for t, c in zip(row, line))
block = "BURN_RAMP = (\n"
for i in range(0, len(ramp), 8):
    block += "    " + ", ".join(map(repr, ramp[i:i+8])) + ",\n"
block += ")\nIGNITION = (\n" + "".join(f"    {tuple(row)},\n" for row in starts)
block += ")\nSMOKE = {\n" + "".join(f"    {k}: {v!r},\n" for k, v in smoke.items()) + "}"
source = target.read_text()
start = source.index("BURN_RAMP = (")
end = source.index("\n\n\n", start)
target.write_text(source[:start] + block + source[end:])
