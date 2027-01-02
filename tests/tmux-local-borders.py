"""Exercise OSC 7760 negotiation and per-client border traffic on private PTYs.

Run with python3 tests/tmux-local-borders.py /path/to/built/tmux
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


QUERY = b"\033]7760;?\033\\"
LOCAL = b"\033]7760;1\033\\"
NATIVE = b"\033]7760;0\033\\"
EDGE = b"\033]7757;"
EFFECTS = re.compile(rb"\033]7760;1((?:;[0-9,]+)*)\033\\")
EDGES = re.compile(rb"\033]7757;([0-9a-f:;]+)\033\\")


def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, cols * 8, rows * 25))


def read(fd, seconds, until=None):
    data = bytearray()
    deadline = time.monotonic() + seconds
    while (remaining := deadline - time.monotonic()) > 0:
        if not select.select([fd], [], [], remaining)[0]:
            break
        data.extend(os.read(fd, 65536))
        if until and until in data:
            return bytes(data)
    assert until is None, (until, data[-200:])
    return bytes(data)


def expect(fd, modes):
    # Drain the entire synchronized frame, including all the base colours.
    output = bytearray()
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        output.extend(read(fd, 0.08))
        if not (messages := EFFECTS.findall(output)):
            continue
        current = {}
        for row in messages[-1].split(b";")[1:]:
            pane, mode, period, phase = map(int, row.split(b","))
            assert pane not in current and 0 <= phase < period
            current[pane] = (mode, period)
        if current == modes and EDGE in output:
            assert QUERY not in output
            return bytes(output)
    raise AssertionError((modes, EFFECTS.findall(output), output[-200:]))


with tempfile.TemporaryDirectory() as tmp:
    binary = str(Path(sys.argv[1]).resolve())
    cmd = [binary, "-S", tmp + "/server", "-f", "/dev/null", "-T", "RGB,sync"]
    env = dict(HOME=tmp, TERM="xterm-256color", PATH=os.environ["PATH"],
               SHELL="/bin/bash", LC_ALL="C.UTF-8")
    clients = {}

    def tm(*args):
        return subprocess.check_output(cmd + list(args), env=env, text=True, timeout=4).strip()

    def attach(tabby=True):
        master, slave = pty.openpty()
        resize(master, 100, 30)
        client_env = dict(env, TABBY_CONFIG_DIRECTORY=tmp) if tabby else env
        proc = subprocess.Popen(cmd + ["attach", "-t", "frames"], env=client_env,
                                stdin=slave, stdout=slave, stderr=slave)
        clients[master] = (proc, os.ttyname(slave))
        os.close(slave)
        data = read(master, 3, QUERY if tabby else b"\033[?1049h")
        if tabby:
            assert data.count(QUERY) == 1 and b"\033]7759;1;" in data
        return master

    def detach(master):
        proc, name = clients[master]
        tm("detach-client", "-t", name)
        read(master, 3, NATIVE)
        proc.wait(timeout=4)
        os.close(master)
        del clients[master]

    tm("new-session", "-d", "-s", "frames", "-x", "100", "-y", "29", "exec cat")
    try:
        tm("set", "-g", "status-interval", "0")
        tm("set", "-g", "mouse", "on")
        for key, value in [("pane-border-type", "separate"), ("pane-border-compact", "on"),
                           ("pane-border-status", "top"), ("pane-border-bottom", "on"),
                           ("pane-active-border-style", "fg=#b1e969"), ("@pane-border-progress", "on"),
                           ("@pane-border-glow", "pulse-focused"), ("@pane-border-glow-period", "2500")]:
            tm("set", "-gw", key, value)

        fd = attach()
        pulse, sweep = (1, 2500), (2, 2500)
        # The original, unacknowledged client must continue animating.
        read(fd, 1.1)
        before = read(fd, 0.5)
        assert before.count(EDGE) > 4 and QUERY not in before and not EFFECTS.search(before)
        os.write(fd, LOCAL[:6])
        os.write(fd, LOCAL[6:])
        output = expect(fd, {0: pulse})
        # All long spans must now carry a single, undimmed colour.
        colours = [edge.split(b":")[1] for line in EDGES.findall(output)
                   if int(line.split(b";")[2]) > 4 for edge in line.split(b";")[4:] if edge]
        assert colours and set(colours) == {b"02b1e969"}, set(colours)
        os.write(fd, LOCAL)  # Duplicates never leak into a shell or restart an effect.
        after = read(fd, 0.5)
        assert EDGE not in after and b"7760" not in after, after[-200:]
        assert not tm("capture-pane", "-p")
        print(f"Idle 100x30, 500 ms: {len(before)} -> {len(after)} PTY bytes")

        tm("split-window", "-v", "exec cat")
        expect(fd, {0: sweep, 1: pulse})
        tm("select-pane", "-t", "%0")
        expect(fd, {0: pulse, 1: sweep})
        tm("select-pane", "-m", "-t", "%1")
        marked = expect(fd, {0: pulse, 1: pulse})
        assert b"02ff9f43" in marked
        tm("select-pane", "-M")
        expect(fd, {0: pulse, 1: sweep})
        tm("resize-pane", "-Z")
        expect(fd, {0: pulse})
        tm("resize-pane", "-Z")
        expect(fd, {0: pulse, 1: sweep})
        resize(fd, 103, 31)
        os.kill(clients[fd][0].pid, signal.SIGWINCH)
        changed = expect(fd, {0: pulse, 1: sweep})
        assert b"\033]7759;1;103;31;" in changed

        # Explicit progress, failure flash and the persistent failure pulse.
        tm("set", "-p", "@pane-task", "build:1:-1")
        assert b"027ccbff" in expect(fd, {0: sweep, 1: sweep})
        tm("set", "-p", "@pane-task", "build:1:45")
        bar = expect(fd, {1: sweep})
        assert b"027ccbff" in bar and b"022e3432" in bar
        tm("set", "-p", "@pane-task", f"fail:{time.monotonic_ns() // 1000000}")
        expect(fd, {1: sweep})
        assert EDGE in read(fd, 0.2)
        failed = expect(fd, {0: pulse, 1: sweep})
        assert b"02ff746c" in failed
        assert EDGE not in read(fd, 0.25)
        tm("set", "-pu", "@pane-task")
        expect(fd, {0: pulse, 1: sweep})
        tm("send-keys", "-l", "\033]9;4;1;50\007\n")
        expect(fd, {1: sweep})
        assert EDGE in read(fd, 0.25)
        tm("send-keys", "-l", "\033]9;4;0;0\007\n")
        expect(fd, {0: pulse, 1: sweep})
        # Losing the shared layout suspends the negotiated mode. A valid
        # layout on the same tty resumes it without another capability probe.
        tm("set", "-w", "pane-border-compact", "off")
        read(fd, 2, NATIVE)
        tm("set", "-w", "pane-border-compact", "on")
        expect(fd, {0: pulse, 1: sweep})
        os.write(fd, NATIVE)
        read(fd, 2, NATIVE)
        assert EDGE in read(fd, 0.3)
        os.write(fd, LOCAL)
        expect(fd, {0: pulse, 1: sweep})
        detach(fd)

        # Per-tty negotiation survives mixed old and new terminals.
        fd = attach()
        os.write(fd, LOCAL)
        expect(fd, {0: pulse, 1: sweep})
        old = attach()
        plain = attach(False)
        read(fd, 0.4)
        read(old, 0.3)
        read(plain, 0.3)
        assert EDGE not in read(fd, 0.3)
        output = read(old, 0.25)
        assert EDGE in output and QUERY not in output and not EFFECTS.search(output)
        output = read(plain, 0.25)
        assert output and EDGE not in output and b"7760" not in output
        print("OSC 7760 focus, mark, zoom, resize, progress, notices, opt-out and mixed clients passed")
    finally:
        subprocess.run(cmd + ["kill-server"], env=env, check=False)
        # A legacy client can still have several frames waiting in its PTY.
        for master in clients:
            os.close(master)
        for proc, _ in clients.values():
            proc.wait(timeout=4)
