"""A synchronized text-only edit beside an image must preserve SIXEL pixels.

Run with python3 tests/tmux-sixel-redraw.py /path/to/built/tmux
"""

import fcntl
import os
from pathlib import Path
import pty
import select
import struct
import subprocess
import sys
import tempfile
import termios
import time


def read_frame(fd, marker):
    data = bytearray()
    end = time.monotonic() + 4
    while time.monotonic() < end:
        if select.select([fd], [], [], 0.15)[0]:
            data.extend(os.read(fd, 65536))
        elif marker in data:
            return bytes(data)
    raise AssertionError((marker, data[-200:]))


def controlling_tty():
    os.setsid()
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)


with tempfile.TemporaryDirectory() as tmp:
    env = dict(HOME=tmp, TERM="xterm-256color", PATH=os.environ["PATH"],
               SHELL="/bin/bash", LC_ALL="C.UTF-8")
    cmd = [str(Path(sys.argv[1]).resolve()), "-S", tmp + "/server",
           "-f", "/dev/null", "-T", "sixel,RGB,sync"]
    # Wait for a key between frames. Do not request a refresh, which would
    # mask a text-only erase by re-sending every placement in the grid.
    program = r"""
stty raw -echo
read -rn1
printf '\033[3;1H\033P9;1q"1;1;8;6#1;2;80;90;20!8~\033\\'
read -rn1
printf '\033[?2026h\033[3;9Hupdated\033[?2026l'
read -rn1
"""
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 20, 110, 880, 500))
    client = subprocess.Popen(cmd + ["new", "bash", "-c", program], env=env,
                              stdin=slave, stdout=slave, stderr=slave,
                              preexec_fn=controlling_tty)
    os.close(slave)
    try:
        read_frame(master, b"\033[?1049h")
        os.write(master, b"a")
        read_frame(master, b"\033P")
        os.write(master, b"b")
        edit = read_frame(master, b"updated")
        assert b"\033P" in edit, edit
        print("SIXEL row repainted together with adjacent text")
    finally:
        subprocess.run(cmd + ["kill-server"], env=env, check=False)
        client.wait(timeout=4)
        os.close(master)
