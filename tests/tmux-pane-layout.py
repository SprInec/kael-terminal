"""Read OSC 7759 from a real, isolated tmux client and check it against the server.

Run with python3 tests/tmux-pane-layout.py /path/to/built/tmux
"""

import fcntl
import os
from pathlib import Path
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time


def resize(master, cols, rows):
    size = struct.pack("HHHH", rows, cols, cols * 8, rows * 25)
    fcntl.ioctl(master, termios.TIOCSWINSZ, size)


def read_until(master, marker):
    output = bytearray()
    pattern = re.compile(re.escape(marker)) if isinstance(marker, bytes) else marker
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        if select.select([master], [], [], 0.08)[0]:
            output.extend(os.read(master, 65536))
            match = pattern.search(output)
            if match:
                return match.group(1) if pattern.groups else bytes(output)
    raise AssertionError((marker, re.findall(rb"\x1b\]7759;([^\x1b]+)", output), output[-150:]))


with tempfile.TemporaryDirectory() as tmp:
    env = dict(HOME=tmp, TERM="xterm-256color", PATH=os.environ["PATH"],
               SHELL="/bin/bash", LC_ALL="C.UTF-8")
    cmd = [str(Path(sys.argv[1]).resolve()), "-S", tmp + "/server",
           "-f", "/dev/null", "-T", "RGB,sync"]

    def run(*args):
        return subprocess.check_output(cmd + list(args), text=True, env=env, timeout=5).strip()

    def attach(tabby):
        master, slave = pty.openpty()
        resize(master, 100, 30)
        client_env = dict(env, TABBY_CONFIG_DIRECTORY=tmp) if tabby else env
        client = subprocess.Popen(cmd + ["attach", "-t", "layout"], env=client_env,
                                  stdin=slave, stdout=slave, stderr=slave)
        os.close(slave)
        return client, master

    def expect_layout(flags=0):
        # Compare actual PTY body offsets, not guessed frame widths.
        header = run("display", "-p", "#{window_width} #{window_height} #{window_id} #{pane_id}")
        cols, rows, window, active = header.split()
        panes = run("list-panes", "-F", "#{pane_id},#{pane_left},#{pane_top},#{pane_width},"
                    "#{pane_height},#{pane_floating_flag}").replace("%", "").splitlines()
        if flags & 1:
            panes = [pane for pane in panes if pane.split(",")[0] == active[1:]]
        msg = ";".join(["1", cols, str(int(rows) + 1), window[1:], active[1:], str(flags)])
        pattern = re.compile(rb"\033]7759;" + msg.encode() + rb";([0-9,;]+)\033\\")
        packet = read_until(master, pattern).decode().split(";")
        assert sorted(packet) == sorted(panes), (packet, panes)
        if flags & 4:
            assert packet[-1].endswith(",1"), packet

    def check_drag_edges():
        def geometry():
            return tuple(map(int, run("display", "-p",
                "#{pane_left} #{pane_top} #{pane_width} #{pane_height}").split()))

        def mouse(button, x, y, end="M"):
            os.write(master, f"\033[<{button};{x};{y}{end}".encode())

        def expect(x, y):
            deadline = time.monotonic() + 2
            while time.monotonic() < deadline:
                actual = geometry()
                if actual == (x, y, width, height):
                    return
                if select.select([master], [], [], .02)[0]:
                    os.read(master, 65536)
            raise AssertionError((actual, (x, y, width, height)))

        # SGR is one-based. The last row belongs to the status line.
        left, top, width, height = geometry()
        grab = left + width // 2
        mouse(0, grab, top)
        mouse(32, 1, 1)
        expect(1, 1)
        mouse(32, 2, 1)  # Crossing the corner must not start a resize.
        mouse(32, 100, 29)
        expect(99 - width, 28 - height)
        mouse(32, grab, top)
        expect(left, top)
        mouse(32, 1, 30)
        expect(1, 28 - height)
        mouse(0, 1, 30, "m")
        # A fresh drag after releasing over status must use its own anchor.
        mouse(0, 6, 28 - height)
        mouse(32, 6 + left - 1, top)
        mouse(0, 6 + left - 1, top, "m")
        expect(left, top)

    clear = b"\033]7759;0\033\\"
    run("new-session", "-d", "-s", "layout", "-x", "100", "-y", "29", "sleep 60")
    for option, value in [("pane-border-type", "separate"), ("pane-border-compact", "on"),
                          ("pane-border-status", "top"), ("pane-border-bottom", "on")]:
        run("set", "-gw", option, value)

    client, master = attach(True)
    try:
        expect_layout()
        run("split-window", "-h", "sleep 60")
        expect_layout()
        run("split-window", "-v", "sleep 60")
        expect_layout()
        run("select-pane", "-U")
        expect_layout()
        run("resize-pane", "-Z")
        expect_layout(1)
        run("resize-pane", "-Z")
        expect_layout()
        run("break-pane", "-W", "-x", "60%", "-y", "60%")
        expect_layout(4)
        run("move-pane", "-P", "centre")
        expect_layout(4)
        run("set", "-g", "mouse", "on")
        check_drag_edges()
        run("join-pane")
        expect_layout()
        run("new-window", "sleep 60")
        expect_layout()
        run("previous-window")
        expect_layout()
        run("set", "-g", "@kael-prefix-hint", "Prefix")
        os.write(master, b"\002")
        expect_layout(2)
        os.write(master, b"\033")
        expect_layout()

        popup = subprocess.Popen(cmd + ["display-popup", "-E", "sleep 20"], env=env)
        try:
            read_until(master, re.compile(rb"\033]7759;1;100;30;\d+;\d+;6;"))
            check_drag_edges()
        finally:
            run("display-popup", "-C")
            popup.wait(timeout=4)
        expect_layout()

        for option, disabled, restored in [
            ("pane-border-compact", "off", "on"),
            ("pane-border-bottom", "off", "on"),
            ("pane-border-lines", "double", "rounded"),
            ("status-position", "top", "bottom"),
        ]:
            run("set", option, disabled)
            read_until(master, clear)
            run("set", option, restored)
            expect_layout()

        # A different client or manual size can leave a clipped layout.
        run("resize-window", "-x", "120")
        read_until(master, clear)
        run("set", "-w", "window-size", "latest")
        expect_layout()

        resize(master, 113, 34)
        os.kill(client.pid, signal.SIGWINCH)
        read_until(master, b"\033]7759;1;113;34;")
        run("set", "-w", "@pane-border-glow", "pulse")
        read_until(master, b"\033]7757;")
        assert b"\033]7759;" not in read_until(master, b"\033]7757;")
        run("detach-client")
        read_until(master, clear)
        client.wait(timeout=4)
        os.close(master)

        client, master = attach(True)
        read_until(master, b"\033]7759;1;100;30;")
        run("detach-client")
        client.wait(timeout=4)
        os.close(master)

        client, master = attach(False)
        output = read_until(master, b"\033[?2026l")
        assert b"\033]7759;" not in output
        print("Tabby layout, split, focus, zoom, float, popup, fallback, resize and reattach passed")
    finally:
        subprocess.run(cmd + ["kill-server"], env=env, check=False)
        client.wait(timeout=4)
        os.close(master)
