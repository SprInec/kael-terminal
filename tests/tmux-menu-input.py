"""Exercise native menu targets after switching between mouse and keyboard.

Run with python3 tests/tmux-menu-input.py /path/to/built/tmux
"""
import fcntl
import os
from pathlib import Path
import pty
import re
import select
import struct
import subprocess
import sys
import tempfile
import termios
import time


with tempfile.TemporaryDirectory() as tmp:
    env = dict(HOME=tmp, TERM="xterm-256color", PATH=os.environ["PATH"], SHELL="/bin/bash",
               LC_ALL="C.UTF-8", TABBY_CONFIG_DIRECTORY=tmp)
    cmd = [str(Path(sys.argv[1]).resolve()), "-S", tmp + "/server", "-f", "/dev/null", "-T", "RGB"]

    def tmux(*args):
        return subprocess.check_output(cmd + list(args), env=env, text=True, timeout=4).strip()

    def drain(marker=b""):
        output = bytearray()
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            if select.select([master], [], [], 0.05)[0]:
                output.extend(os.read(master, 65536))
            elif marker in output:
                return output
        raise AssertionError((marker, output[-120:]))

    def open_menu():
        return subprocess.Popen(
            cmd + ["display-menu", "-MO", "-x", "0", "-y", "0", "-T", "Test",
                   "First", "a", "set -g @picked first", "",
                   "Second", "b", "set -g @picked second", "Third", "c", "set -g @picked third"],
            env=env,
        )

    tmux("new-session", "-ds", "menu", "-x", "80", "-y", "24", "exec cat")
    tmux("set", "-g", "mouse", "on")
    tmux("set", "-g", "status-interval", "0")
    master, slave = pty.openpty()
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 640, 600))
    client = subprocess.Popen(cmd + ["attach", "-t", "menu"], env=env, stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)
    menu = None
    try:
        drain()
        # Terminal rows count the frame and separator. Hover over Third,
        # change the highlighted item to Second without moving the mouse,
        # then press the primary button in the same spot.
        for click, expected in [(False, "second"), (True, "third")]:
            tmux("set", "-gu", "@picked")
            menu = open_menu()
            drain(b"Third")
            os.write(master, b"\033[<35;4;5M")
            drain()
            os.write(master, b"k")
            drain()
            os.write(master, b"\033[<0;4;5M" if click else b"\r")
            assert menu.wait(timeout=4) == 0
            drain()
            actual = tmux("show", "-gqv", "@picked")
            assert actual == expected, (expected, actual)
        config = Path(__file__).resolve().parents[1] / "config/tmux/independent-borders.conf"
        binding = config.read_text().split("bind-key -T root MouseDown3Pane", 1)[1].split("\n}")[0]
        menu_conf = Path(tmp) / "menu.conf"
        menu_conf.write_text("bind-key -T root MouseDown3Pane" + binding + "\n}\n")
        tmux("source-file", str(menu_conf))
        tmux("set", "-s", "escape-time", "0")
        drain()
        for x, y in [(11, 4), (77, 22)]:
            time.sleep(0.4)  # Avoid tmux interpreting the next press as a double click.
            os.write(master, f"\033[<2;{x};{y}M".encode())
            out = drain(b"Zoom")
            # tmux can position the cursor with CUP or a row move followed by CHA.
            prefix, corner, _ = out.partition("┌".encode())
            assert corner, out[:300]
            row, col = re.findall(rb"\033\[(\d+);(\d+)H", prefix)[-1]
            columns = re.findall(rb"\033\[(\d+)G", prefix)
            left, top = int(columns[-1] if prefix.endswith(b"G") else col), int(row)
            if x == 11:
                assert (left, top) == (x, y), (left, top)
            else:
                assert 1 < left < x - 20 and 1 < top < y, (left, top)
            os.write(master, b"\033")
            drain()
        # Compare window widths numerically when shortening the directory.
        title = next(line.split("'")[1] for line in config.read_text().splitlines()
                     if "display-menu" in line and "pane_current_path" in line)
        for directory, expected in [(Path(tmp), "~"), (Path(tmp) / "项目", "~/项目"), (Path("/tmp"), "/tmp")]:
            directory.mkdir(exist_ok=True)
            pane = tmux("new-window", "-dP", "-F", "#{pane_id}", "-c", str(directory), "exec cat")
            text = tmux("display-message", "-p", "-t", pane, title)
            assert text.endswith(" · " + expected), (directory, text)
        deep = Path(tmp) / "a-long-parent-directory" / "worktrees" / "KaelTerminal" / "日志 2027"
        deep.mkdir(parents=True)
        pane = tmux("new-window", "-dP", "-F", "#{pane_id}", "-c", str(deep), "exec cat")
        for width, suffix in [(237, "KaelTerminal/日志 2027"), (48, "日志 2027"), (36, "日志 2027")]:
            tmux("resize-window", "-t", pane, "-x", str(width))
            text = tmux("display-message", "-p", "-t", pane, title)
            assert " · …" in text and text.endswith(suffix), (width, text)
        drain()
        print("tmux menu keyboard, direct clicks and long directory names OK")
    finally:
        tmux("kill-server")
        client.wait(timeout=4)
        if menu:
            menu.wait(timeout=4)
        os.close(master)
