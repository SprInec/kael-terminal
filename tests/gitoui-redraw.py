"""Check Gitoui's Sixel output in a private PTY, without a display or tmux server.

Usage: python3 tests/gitoui-redraw.py /path/to/gitoui
"""

import fcntl
import os
from pathlib import Path
import pty
import re
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
import time

binary = Path(sys.argv[1]).resolve()
config = Path(__file__).resolve().parents[1] / "config/gitoui"


def collect(fd, seconds):
    deadline = time.monotonic() + seconds
    output = bytearray()
    while time.monotonic() < deadline:
        if select.select([fd], [], [], 0.02)[0]:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            output.extend(chunk)
    return bytes(output)


with tempfile.TemporaryDirectory() as tmp:
    repo = Path(tmp) / "repo"
    repo.mkdir()
    shutil.copytree(config, Path(tmp) / "config/gitoui")
    env = dict(
        HOME=tmp,
        TERM="xterm-256color",
        COLORTERM="truecolor",
        PATH=os.environ["PATH"],
        XDG_CONFIG_HOME=tmp + "/config",
        XDG_CACHE_HOME=tmp,
        LC_ALL="C.UTF-8",
        GIT_CONFIG_GLOBAL="/dev/null",
        GIT_CONFIG_NOSYSTEM="1",
    )

    def git(*args):
        subprocess.run(
            ["git", *args], cwd=repo, env=env, check=True, stdout=subprocess.DEVNULL
        )

    git("init", "-b", "main")
    git("config", "user.name", "test")
    git("config", "user.email", "test@example.org")
    for i in range(36):
        (repo / "demo.py").write_text(f"print({i})\n")
        git("add", "demo.py")
        git("commit", "-qm", f"feat: row {i:02} sample")

    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 32, 176, 1760, 704))
    proc = subprocess.Popen(
        [binary, "--no-update-check"],
        stdin=slave,
        stdout=slave,
        stderr=slave,
        cwd=repo,
        env=dict(env, TERM_PROGRAM="Tabby"),
    )
    os.close(slave)
    try:
        assert b"Inspector" in collect(master, 2.0)
        for name, keys in [
            ("down", b"j"),
            ("up", b"k"),
            ("repeat", b"jjjjjjjj"),
            ("hover", b"\033[<35;57;10M"),
            ("leave", b"\033[<35;15;1M"),
            ("palette", b"\x10"),
            ("dismiss", b"\x1b"),
        ]:
            os.write(master, keys)
            data = collect(master, 0.8 if name == "hover" else 0.55)
            assert proc.poll() is None
            assert b"\033[2J" not in data, name
            frames = data.count(b"\033[?2026h")
            assert frames > 0 and frames == data.count(b"\033[?2026l"), name
            uploads = data.count(b"\033P")
            if name in ("down", "up"):
                assert uploads == 2, (name, uploads)
            if name == "dismiss":
                assert uploads == 0, (name, uploads)
            print(f"{name}  {uploads} image rows / {frames} synchronized frames")
        # Popup starts at x=26. Two cells each for border/padding and cursor.
        os.write(master, b"\x10author")
        collect(master, 0.35)
        os.write(master, b"\r")
        popup = collect(master, 1.6)
        graph_row = re.compile(rb"\033\[(\d+);31H\033\[(\d+)X\033P[0-9;]*q")
        positions = set(graph_row.findall(popup))
        # 32 rows minus app chrome (3), borders (2), header (11) and hints (1).
        assert len(positions) == 15, positions
        # Resizing should move the image lanes with the popup without a full clear.
        os.write(master, b"-")
        smaller = collect(master, 0.8)
        assert b"\033[2J" not in smaller
        moved = re.compile(rb"\033\[(\d+);35H\033\[(\d+)X\033P[0-9;]*q")
        assert len(set(moved.findall(smaller))) == 13, moved.findall(smaller)
        os.write(master, b"0")
        reset = collect(master, 0.8)
        assert b"\033[2J" not in reset and set(graph_row.findall(reset)) == positions
        os.write(master, b"j")
        assert len(graph_row.findall(collect(master, 0.6))) == 2
        os.write(master, b"/row 02")
        filtered = collect(master, 2.5)
        updates = [graph_row.findall(frame) for frame in filtered.split(b"\033[?2026h")]
        assert [len(rows) for rows in updates if rows][-1:] == [1], updates
        os.write(master, b"\033")
        assert len(set(graph_row.findall(collect(master, 1.6)))) == 15
        os.write(master, b"\033")
        assert not graph_row.search(collect(master, 0.55))
        print("author graph: 15 rows, one filtered row, restored, dismissed")
        # tmux initially uses 16x32 until the client reports the actual cell
        # size. Keep rows/columns fixed and send neither input nor SIGWINCH.
        for w, h in [(16, 32), (8, 25)]:
            size = struct.pack("HHHH", 32, 176, 176 * w, 32 * h)
            fcntl.ioctl(master, termios.TIOCSWINSZ, size)
            data = collect(master, 1.2)
            # Old 32px images can spill into the footer on a 25px grid.
            assert data.count(b"\033[2J") == 1, (w, h, data.count(b"\033[2J"))
            data = data.split(b"\033[2J")[1]
            rows = re.findall(rb"\033P[0-9;]*q(.*?)\033\\", data, re.S)
            assert len(rows) >= 28, (w, h, len(rows))
            # Each '-' advances by six pixels on a continuous branch line.
            assert all(row.rstrip(b"-").count(b"-") == (h - 1) // 6 for row in rows[-27:]), (
                w, h, [row.count(b"-") for row in rows]
            )
            assert b"\033P" not in collect(master, 0.4)
            print(f"pixel-only resize to {w}x{h}  {len(rows)} graph rows")
    finally:
        proc.terminate()
        proc.wait(timeout=4)
        os.close(master)

    # The graph is wider than the capped column, and the history is long
    # enough to trigger background loading. Interleave 55 side branches.
    history = []
    for i in range(2200):
        branch = "main" if i < 2000 or i % 2 == 0 else f"feature/{i % 55}"
        history.append(
            f"commit refs/heads/{branch}\nmark :{i + 1}\n"
            f"committer River <test@example.org> {1700000000 + i} +0000\n"
            f"data 8\nrow {i:04}\n"
        )
        if i == 0:
            history.append("from refs/heads/main^0\n")
        if 2000 < i < 2110 and i % 2:
            history.append("from :1999\n")
        history.append("\n")
    subprocess.run(
        ["git", "fast-import", "--quiet"],
        input="".join(history).encode(), cwd=repo, env=env, check=True,
    )
    master, slave = pty.openpty()

    # Show enough rows to include all 55 lanes in the visible graph.
    def resize(width, height=125):
        size = struct.pack("HHHH", height, width, width * 8, height * 25)
        fcntl.ioctl(master, termios.TIOCSWINSZ, size)

    resize(190)
    proc = subprocess.Popen(
        [binary, "--no-update-check"],
        stdin=slave, stdout=slave, stderr=slave, cwd=repo,
        env=dict(env, TERM_PROGRAM="tmux", TMUX=tmp + "/kael-borders-sixel,123,0"),
    )
    os.close(slave)
    try:
        assert collect(master, 2).count(b"\033P") >= 28
        for width in (190, 90):
            if width == 90:
                resize(width)
                collect(master, 0.6)
            for action, key in (("right", b"\033[C"), ("left", b"\033[D"),
                                ("end", b"G"), ("home", b"g")):
                os.write(master, key)
                data = collect(master, 0.7)
                images = data.count(b"\033P")
                if action == "end":
                    # Only main remains. The heading should move next to Graph,
                    # even though the other end of the history has 55 branches.
                    start = 27 if width == 190 else 1
                    heading = re.search(rb"\033\[2;(\d+)H(?:\033\[[0-9;]*m)* Commit message", data)
                    assert heading and int(heading[1]) == start + 7, (width, heading)
                print(f"{width} columns / {action}  {images} image rows")
                assert images >= 20, (width, action, images)

        # No input and no controlling tty to deliver SIGWINCH. Verify that
        # the final image pass is anchored to the new graph column, including
        # width-only resizes and the References sidebar breakpoint.
        row = re.compile(rb"\033\[(\d+);(\d+)H\033\[(\d+)X\033P[0-9;]*q")
        for width, height, column in [
            (110, 20, 1), (237, 43, 27), (248, 43, 27),
            (110, 20, 1), (237, 43, 27),
        ]:
            resize(width, height)
            data = collect(master, 1.2)
            placements = row.findall(data.split(b"\033[2J")[-1])
            last = placements[-(height - 4):]
            assert [int(y) for y, _, _ in last] == list(range(3, height - 1)), (
                width, height, last
            )
            assert all(int(x) == column and int(w) > 0 for _, x, w in last), last
            print(f"{width}x{height}  {len(last)} graph rows at column {column}")
    finally:
        proc.terminate()
        proc.wait(timeout=4)
        os.close(master)

    # A merge on the first page uses two lanes. Filtering out the side
    # branch leaves a single lane in the exact same screen rows.
    repo = Path(tmp) / "merge-gap"
    repo.mkdir()
    git("init", "-b", "main")
    git("config", "user.name", "test")
    git("config", "user.email", "test@example.org")
    git("commit", "--allow-empty", "-qm", "base")
    git("switch", "-qc", "gap-side")
    git("commit", "--allow-empty", "-qm", "side path")
    git("switch", "-q", "main")
    git("commit", "--allow-empty", "-qm", "straight path")
    git("merge", "-q", "--no-ff", "gap-side", "-m", "straight merge")
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 32, 124, 992, 800))
    proc = subprocess.Popen(
        [binary, "--no-update-check", "--graph-renderer", "sixel"],
        stdin=slave, stdout=slave, stderr=slave, cwd=repo, env=env,
    )
    os.close(slave)
    try:
        collect(master, 1)
        os.write(master, b"\x10author")
        collect(master, 0.3)
        os.write(master, b"\r")
        before = collect(master, 1)
        os.write(master, b"/straight")
        after = collect(master, 1.5)
        # The graph starts in column 5. Its two 2-cell lanes contract
        # to one. ECH must include the two blank cells before the date.
        placement = re.compile(rb"\033\[(\d+);5H\033\[(\d+)X\033P")
        assert (b"14", b"6") in placement.findall(before), placement.findall(before)
        assert placement.findall(after)[-2:] == [(b"14", b"4"), (b"15", b"4")], placement.findall(after)
        print("author merge: two lanes to one, both gutter cells erased")
    finally:
        proc.terminate()
        proc.wait(timeout=4)
        os.close(master)
