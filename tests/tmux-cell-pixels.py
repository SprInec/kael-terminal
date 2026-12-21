"""Verify that a late terminal pixel report reaches the pane PTY."""

import fcntl
import os
from pathlib import Path
import pty
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

with tempfile.TemporaryDirectory() as tmp:
    cmd = [str(Path(sys.argv[1]).resolve()), "-S", tmp + "/sock", "-f", "/dev/null"]
    env = dict(HOME=tmp, TERM="xterm-256color", PATH=os.environ["PATH"], LC_ALL="C.UTF-8")
    master, slave = pty.openpty()

    def resize(w, h):
        size = struct.pack("HHHH", 25, 80, 80 * w, 25 * h)
        fcntl.ioctl(master, termios.TIOCSWINSZ, size)

    resize(16, 32)
    proc = subprocess.Popen(cmd + ["new", "-s", "test", "sleep 30"],
                            stdin=slave, stdout=slave, stderr=slave, env=env)
    try:
        for w, h in [(16, 32), (8, 25), (9, 24)]:
            if w != 16:
                resize(w, h)
                os.kill(proc.pid, signal.SIGWINCH)
            deadline = time.monotonic() + 3
            while True:
                time.sleep(0.05)
                assert proc.poll() is None
                result = subprocess.run(cmd + ["display", "-p", "#{pane_tty}"],
                                        capture_output=True, env=env, text=True)
                path = result.stdout.strip()
                if path:
                    with open(path, "rb", buffering=0) as pane:
                        size = fcntl.ioctl(pane, termios.TIOCGWINSZ, bytes(8))
                    rows, cols, x, y = struct.unpack("HHHH", size)
                    if (cols, rows, x, y) == (80, 24, 80 * w, 24 * h):
                        print(f"80x24 pane received {w}x{h} cells")
                        break
                assert time.monotonic() < deadline, (w, h, path)
    finally:
        if proc.poll() is None:
            subprocess.run(cmd + ["kill-server"], env=env, check=True)
        proc.wait(timeout=4)
        os.close(master)
        os.close(slave)
