"""Check client-local drop previews and cursor visibility on an isolated PTY.

Run with python3 tests/tmux-drop-layout.py /path/to/built/tmux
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


CLEAR = b"\033]7761;0\033\\"
DROP = re.compile(rb"\033]7761;1;([0-9;]+)\033\\")
CURSOR = re.compile(rb"\033\[\?25([hl])")
SHOW, HIDE = b"\033[?25h", b"\033[?25l"


def read(marker=None, timeout=2):
    output = bytearray()
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if select.select([master], [], [], 0.06)[0]:
            output.extend(os.read(master, 65536))
        elif marker is None or marker in output:
            return bytes(output)
    raise AssertionError((marker, DROP.findall(output), output[-150:]))


def mouse(button, x, y, end="M"):
    os.write(master, f"\033[<{button};{x + 1};{y + 1}{end}".encode())


with tempfile.TemporaryDirectory() as tmp:
    env = dict(HOME=tmp, TERM="xterm-256color", PATH=os.environ["PATH"], SHELL="/bin/bash",
               LC_ALL="C.UTF-8", TABBY_CONFIG_DIRECTORY=tmp)
    cmd = [str(Path(sys.argv[1]).resolve()), "-S", tmp + "/server", "-f", "/dev/null",
           "-T", "RGB,sixel,sync"]

    def tm(*args):
        return subprocess.check_output(cmd + list(args), env=env, text=True, timeout=4).strip()

    def pane(pane_id):
        return tuple(map(int, tm("display", "-pt", f"%{pane_id}", "#{pane_index} #{pane_left} "
                                 "#{pane_top} #{pane_width} #{pane_height}").split()))

    def frame(pane_id):
        _, x, y, w, h = pane(pane_id)
        return x - 1, y - 1, x + w, y + h

    def press():
        _, x, y, _, _ = pane(0)
        mouse(0, x + 6, y - 1)
        read()

    def preview(x, y, action, target=1, small=0):
        mouse(32, x, y)
        data = read(b"\033]7761;1;")
        assert len(data) < 160 and b"\033]7757;" not in data and b"\033P" not in data, data[:200]
        packet, = DROP.findall(data)
        window, src, dst, a, b, drop, invalid, *box = map(int, packet.split(b";"))
        assert (window, src, dst, a, b, drop, invalid) == (
            0, 0, target, pane(0)[0], pane(target)[0], action, small), packet
        assert len(box) == 4 and 0 <= box[0] < box[2] < 100 and 0 <= box[1] < box[3] < 29
        return tuple(box), data

    tm("new-session", "-d", "-s", "drag", "-x", "100", "-y", "29", "exec cat")
    tm("set", "-g", "mouse", "on")
    tm("set", "-g", "status-interval", "0")
    tm("set", "-g", "@kael-window-preview", "on")
    tm("set", "-g", "status-format[0]", "#[range=window|1]other window#[norange]")
    for key, value in [("pane-border-type", "separate"), ("pane-border-compact", "on"),
                       ("pane-border-status", "top"), ("pane-border-bottom", "on"),
                       ("pane-border-format", "#{pane_title_drag} Drag pane #{pane_index} #[norange]"),
                       ("pane-base-index", "7")]:
        tm("set", "-gw", key, value)
    tm("split-window", "-hd", "stty raw -echo; exec cat")
    tm("new-window", "-d", "exec cat")
    master, slave = pty.openpty()
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 800, 750))
    client = subprocess.Popen(cmd + ["attach", "-t", "drag"], env=env, stdin=slave,
                              stdout=slave, stderr=slave)
    os.close(slave)
    try:
        read(b"\033]7760;?")
        os.write(master, b"\033]7760;1\033\\")
        read(b"\033]7760;1")
        before = pane(0), pane(1)

        # Window hover hides the source cursor even across subsequent writes.
        mouse(35, 4, 29)
        hover = read(b"\033]7759;1;100;30;0;0;2;")
        assert CURSOR.findall(hover)[-1] == b"l", hover[-100:]
        tm("send-keys", "-t", "%0", "-l", "live-data\n")
        assert SHOW not in read(b"live-data")
        mouse(35, 4, 8)
        assert CURSOR.findall(read(SHOW))[-1] == b"h"

        # A real Sixel placement in the target must not be retransmitted
        # or cleared when the pointer moves between drop zones.
        tm("send-keys", "-t", "%1", "-l", '\033[5;1H\033P9;1q"1;1;8;6#1;2;80;90;20!8~\033\\')
        read(b"\033P")
        press()
        guide, data = preview(10, 5, 2, 0)
        assert guide == frame(0) and HIDE in data
        swap, _ = preview(75, 14, 3)
        assert swap == frame(1)
        mouse(32, 76, 14)
        assert b"7761" not in read()
        tm("send-keys", "-t", "%1", "-l", "unobscured\n")
        live = read(b"unobscured")
        assert b"\033]7757;" not in live and b"7761" not in live
        for action, x, y in [(4, 52, 14), (5, 97, 14), (6, 75, 2), (7, 75, 26)]:
            preview(x, y, action)
        os.write(master, b"\033")
        assert SHOW in read(CLEAR)
        mouse(32, 75, 14)
        mouse(0, 75, 14, "m")
        assert b"7761" not in read()
        assert before == (pane(0), pane(1))

        press()
        preview(75, 14, 3)
        mouse(0, 4, 29, "m")
        assert SHOW in read(CLEAR)
        assert before == (pane(0), pane(1))

        # A switch to another window cannot leave a preview or a pending move.
        press()
        preview(75, 14, 3)
        tm("select-window", "-t", "@1")
        read(CLEAR)
        tm("select-window", "-t", "@0")
        read(b"\033]7759;")
        mouse(0, 75, 14, "m")
        read()
        assert before == (pane(0), pane(1))

        # A renderer change midway through a gesture restores the legacy hint.
        press()
        preview(75, 14, 3)
        os.write(master, b"\033]7760;0\033\\")
        native = read(CLEAR)
        assert "交换位置".encode() in native
        mouse(0, 10, 14, "m")
        read()
        os.write(master, b"\033]7760;1\033\\")
        read(b"\033]7760;1")

        # Layout compatibility is independent of the renderer's opt-in.
        press()
        preview(75, 14, 3)
        tm("set", "-w", "pane-border-compact", "off")
        assert b"\033]7759;0" in read(CLEAR)
        mouse(0, 75, 14, "m")
        read()
        press()
        mouse(32, 75, 14)
        assert b"7761" not in read("交换位置".encode())
        mouse(0, 10, 14, "m")
        read()
        tm("set", "-w", "pane-border-compact", "on")
        read(b"\033]7759;1")

        # Insufficient space returns the target's own frame and forbids commit.
        tm("resize-pane", "-t", "%1", "-x", "1")
        read(b"\033]7759;")
        press()
        _, x, y, w, h = pane(1)
        small, _ = preview(x - 1, y + h // 2, 4, small=1)
        assert small == frame(1)
        mouse(0, x - 1, y + h // 2, "m")
        read(CLEAR)
        assert small == frame(1)
        tm("select-layout", "even-horizontal")
        read(b"\033]7759;")

        # Moving between the final event and button-up uses the release point.
        press()
        top, _ = preview(75, 2, 6)
        preview(75, 14, 3)
        mouse(0, 75, 2, "m")
        read(CLEAR)
        assert frame(0) == top and frame(0)[2] == 99, (frame(0), top)

        # Check that each preview includes the space vacated by the source.
        for action, fx, fy in [(3, .5, .5), (7, .5, .90), (5, .9, .5), (4, .1, .5), (6, .5, .1)]:
            press()
            _, x, y, w, h = pane(1)
            col, row = x + int(fx * w), y + int(fy * h)
            expected, _ = preview(col, row, action)
            mouse(0, col, row, "m")
            read(CLEAR)
            assert frame(0) == expected, (action, frame(0), expected)
        print("OSC 7761 drag, release, cancellation, fallback, live output and hover cursor passed")
    finally:
        subprocess.run(cmd + ["kill-server"], env=env, check=False)
        os.close(master)
        client.wait(timeout=4)
