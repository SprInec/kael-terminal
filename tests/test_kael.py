import fcntl
import json
import os
from pathlib import Path
import pty
import select
import struct
import subprocess
import termios
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
KAEL = ROOT / "bin/kael"


class BrowserTest(unittest.TestCase):
    def test_header_layout_burn_and_recurring_sweep(self):
        import runpy
        module = runpy.run_path(str(KAEL))

        def render(h, w, elapsed=None):
            cells = {}
            def put(y, x, text, color, limit=None):
                self.assertLess(y, h)
                for char in text:
                    self.assertNotIn((y, x), cells)
                    cells[y, x] = (char, color)
                    x += module["width"](char)
                self.assertLess(x, w)

            rows = module["draw_header"](put, h, w, 0, 92, elapsed)
            return rows, cells

        self.assertEqual([module["width"](line) for line in module["LOGO"]], [23, 23])
        for h, w in ((19, 100), (20, 61), (20, 62), (24, 63), (24, 64), (32, 120)):
            rows, final = render(h, w)
            self.assertEqual(rows, 4 if h >= 20 and w >= 62 else 1)
            burn = module["BURN_SECONDS"]
            _, middle = render(h, w, burn * 0.5)
            peak = burn + module["SWEEP_DURATIONS"][0] * 0.5
            _, shine = render(h, w, peak)
            if rows == 1:
                self.assertEqual(middle, final)
                self.assertEqual(shine, final)
                continue
            self.assertTrue(any(module["FIRE_START"] <= color < module["COOL_START"]
                                for _, color in middle.values()))
            self.assertTrue(any(y == 0 for y, x in render(h, w, burn * 0.86)[1]))
            self.assertFalse(any(y == 0 for y, x in final))
            for frame in (shine, final):
                for y, line in enumerate(module["LOGO"], 1):
                    actual = "".join(frame.get((y, x), (" ",))[0] for x in range(2, 2 + len(line)))
                    self.assertEqual(actual, line)
            self.assertTrue(any(color >= module["GLOW_START"] for _, color in shine.values()))
            shades = {color for _, color in final.values() if color in module["GRADIENT"]}
            self.assertGreaterEqual(len(shades), 20)
            self.assertNotEqual(render(h, w, peak + module["SWEEP_PERIOD"])[1], shine)
            self.assertEqual(render(h, w, peak + 2 * module["SWEEP_PERIOD"])[1], shine)
            self.assertEqual(render(h, w, burn + 2)[1], final)

    def test_individual_dot_ignition(self):
        import runpy
        m = runpy.run_path(str(KAEL))
        ticks = m["BURN_TICKS"]
        self.assertEqual(len(m["IGNITION"]), 8)
        self.assertEqual({len(row) for row in m["IGNITION"]}, {46})
        partial = False
        for y, line in enumerate(m["LOGO"]):
            for x, glyph in enumerate(line):
                band = x + 2 * y
                original = ord(glyph) & 255 if glyph != " " else 0
                for t in range(0, ticks, 4):
                    char, color = m["burn_cell"](x, y, t, band)
                    mask = ord(char) & 255 if char != " " else 0
                    self.assertFalse(mask & ~original)
                    self.assertLess(color, len(m["COLORS"]))
                    partial |= 0 < mask < original
                self.assertEqual(m["burn_cell"](x, y, 0, band)[0], glyph)
                if original:
                    self.assertEqual(m["burn_cell"](x, y, ticks-1, band), (glyph, m["GRADIENT"][band]))
        self.assertTrue(partial)

    def test_catalog(self):
        entries = json.loads(subprocess.check_output([KAEL, "--json"]))
        names = {item["name"] for item in entries}
        self.assertEqual(len(names), len(entries))
        self.assertEqual(entries[0]["example"], "kael gitoui")
        self.assertTrue(all(all(item.values()) for item in entries))
        for line in (ROOT / "libexec/releases.tsv").read_text().splitlines():
            if line and not line.startswith("#"):
                self.assertIn(line.split()[0], names)
        for action in "start progress done fail warn clear watch run".split():
            self.assertIn("tmux task " + action, names)
        for script in ("update", "uninstall", "bootstrap", "install"):
            self.assertIn("./" + script + ".sh", names)
        text = subprocess.check_output([KAEL, "进度", "--list"], text=True)
        self.assertIn("tmux task progress 75", text)

    def test_tree_and_shortcuts(self):
        import runpy
        m = runpy.run_path(str(KAEL))

        def tree(query, *expanded):
            return {item.name: (label, parent) for item, label, parent, _ in
                    m["command_tree"](m["search"](query), set(expanded))}

        self.assertNotIn("kael-tmux", subprocess.check_output([KAEL, "--json"], text=True))
        self.assertNotIn("tmux task", tree(""))
        self.assertNotIn("./install.sh doctor", tree(""))
        self.assertIn("./install.sh doctor", tree("", "./install.sh"))
        self.assertEqual(tree("tmux", "tmux")["tmux 快捷键"][1], "tmux")
        self.assertNotIn("tmux task run", tree("", "tmux"))
        self.assertEqual(tree("", "tmux", "tmux task")["tmux task run"][1], "tmux task")
        self.assertEqual(next(iter(tree("tmux task"))), "tmux task")
        self.assertEqual(next(iter(tree("tmux task run"))), "tmux task run")
        entry = m["search"]("tmux 左右分屏")[0]
        self.assertEqual(entry.name, "tmux 快捷键")
        for size in (29, 44, 72, 100):
            lines = [line for line, _ in m["details"](entry, size)]
            self.assertTrue(all(m["width"](line) <= size for line in lines))
            self.assertTrue(any("〔Alt+Space〕" in line for line in lines))
            self.assertEqual(any("◆ 窗格" in line and "◆ 窗口" in line for line in lines), size >= 72)

    def test_linux_entries(self):
        entries = json.loads(subprocess.check_output([KAEL, "--json", "Linux"]))
        commands = {e["name"] for e in entries if e["group"] == "Linux"}
        for cmd in "cd cp mv rm find grep sed awk tar chmod ps df ip curl systemctl".split():
            self.assertIn(cmd, commands)
        for entry in entries:
            self.assertGreaterEqual(len(entry["notes"]), 2)
            self.assertGreaterEqual(len(set(entry["examples"])), 3)
        self.assertIn("无法撤销", subprocess.check_output([KAEL, "--list", "rm", "删除"], text=True))

    def test_tree_navigation(self):
        for w, keys, expected in (
            (100, b" j\rp", b"tmux list-keys -T prefix"),
            (44, b"\x1bOC\x1bOC\x1bOD\x1bODjp", b"./vendor/tmux/build.sh"),
        ):
            master, slave = pty.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, w, 0, 0))
            env = dict(os.environ, TERM="xterm-256color", LC_ALL="C.UTF-8", KAEL_NO_MOTION="1")
            with subprocess.Popen([KAEL, "tmux"], stdin=slave, stdout=slave, stderr=slave, env=env) as proc:
                try:
                    output = bytearray()
                    deadline = time.monotonic() + 4
                    while proc.poll() is None and time.monotonic() < deadline:
                        if select.select([master], [], [], 0.1)[0]:
                            output.extend(os.read(master, 65536))
                        if keys and b"tmux" in output:
                            os.write(master, keys)
                            keys = None
                    self.assertEqual(proc.poll(), 0, output[-400:])
                    self.assertIn(expected, output.split(b"\x1b[?1049l")[-1])
                finally:
                    if proc.poll() is None:
                        proc.kill()
                    os.close(slave)
                    os.close(master)

    def test_search_and_print_only(self):
        for h, w in ((28, 108), (14, 44)):
            master, slave = pty.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", h, w, 0, 0))
            with subprocess.Popen([KAEL], stdin=slave, stdout=slave, stderr=slave,
                                  env=dict(os.environ, TERM="xterm-256color", LC_ALL="C.UTF-8")) as proc:
                try:
                    output = b""
                    deadline = time.monotonic() + 4
                    while b"kael" not in output and time.monotonic() < deadline:
                        if select.select([master], [], [], 0.1)[0]:
                            output += os.read(master, 65536)
                    self.assertIn(b"kael", output)
                    os.write(master, b"/uninstall\r\rp")
                    while proc.poll() is None and time.monotonic() < deadline:
                        if select.select([master], [], [], 0.1)[0]:
                            output += os.read(master, 65536)
                    self.assertEqual(proc.poll(), 0, output[-400:])
                    self.assertIn(b"./uninstall.sh --dry-run", output)
                finally:
                    if proc.poll() is None:
                        proc.kill()
                    os.close(slave)
                    os.close(master)

    def test_examples_topics_and_lookup(self):
        entries = json.loads(subprocess.check_output([KAEL, "--json"]))
        for entry in entries:
            self.assertGreaterEqual(len(entry["examples"]), 3, entry["name"])
            self.assertEqual(entry["examples"][0], entry["example"])
            self.assertTrue(all(item.strip() for item in entry["examples"]))
        git = next(e for e in entries if e["name"] == "git")
        self.assertIn("git log", git["topics"])
        self.assertIn("--pane", subprocess.check_output([KAEL, "--help-for", "tmux task run"], text=True))
        self.assertIn("tmux task", subprocess.check_output([KAEL, "--list", "--", "--pane"], text=True))
        self.assertNotEqual(subprocess.run([KAEL, "--help-for", "git log --all"],
                                           capture_output=True).returncode, 0)

    def test_native_help_is_sanitized_and_selects_only_fixed_arguments(self):
        import runpy
        from unittest.mock import patch
        module = runpy.run_path(str(KAEL))
        stdout = "\x1b[31mUsage\x1b[0m\n\x1bPqgraphics\x1b\\\n\x1b]0;title\x07--option"
        with patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, stdout, "")) as run:
            text = module["local_help"]("codex exec")
            self.assertEqual(text, "Usage\n\n--option")
            self.assertEqual(run.call_args.args[0], ("codex", "exec", "--help"))
            self.assertIs(run.call_args.kwargs["stdin"], subprocess.DEVNULL)
            self.assertEqual(module["local_help"]("codex exec"), text)
            run.assert_called_once()

    def test_rgb_help_search_and_example_selection(self):
        for disabled in (False, True):
            env = dict(os.environ, TERM="xterm-256color", LC_ALL="C.UTF-8", COLORTERM="truecolor")
            env.pop("NO_COLOR", None)
            if disabled:
                env["NO_COLOR"] = "1"
            master, slave = pty.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))
            with subprocess.Popen([KAEL, "python3"], stdin=slave, stdout=slave, stderr=slave, env=env) as proc:
                data = bytearray()

                def wait_for(needle):
                    limit = time.monotonic() + 6
                    while needle not in data and time.monotonic() < limit:
                        if select.select([master], [], [], 0.1)[0]:
                            data.extend(os.read(master, 65536))
                    self.assertIn(needle, data, data[-200:])

                try:
                    wait_for("用法".encode())
                    self.assertEqual(b"38;2;177;233;105" in data, not disabled)
                    self.assertEqual(b"48;2;56;70;39" in data, not disabled)
                    os.write(master, b"h")
                    wait_for("选主题".encode())
                    os.write(master, b"/PYTHONPATH\r")
                    wait_for(b"PYTHONPATH")
                    os.write(master, b"h]p")
                    wait_for(b"python3 script.py\r\n")
                    self.assertEqual(proc.wait(timeout=2), 0)
                finally:
                    if proc.poll() is None:
                        proc.kill()
                    os.close(slave)
                    os.close(master)
