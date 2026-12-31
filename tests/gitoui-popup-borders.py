"""Exercise both popup edges over wide text and image lanes in an isolated tmux."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata


def cells(row):
    for ch in row:
        if unicodedata.category(ch).startswith("M"):
            continue
        yield ch
        if unicodedata.east_asian_width(ch) in "WF":
            yield ""


binary = str(Path(sys.argv[1]).resolve())
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    repo = root / "repo"
    repo.mkdir()
    shutil.copytree(
        Path(__file__).resolve().parents[1] / "config/gitoui", root / "config/gitoui"
    )
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("GIT_", "TMUX", "GITHUB_", "GH_"))
    }
    env.update(
        HOME=tmp,
        XDG_CONFIG_HOME=str(root / "config"),
        XDG_CACHE_HOME=tmp,
        GIT_CONFIG_GLOBAL="/dev/null",
        GIT_CONFIG_NOSYSTEM="1",
        LC_ALL="C.UTF-8",
    )
    env.pop("TERM_PROGRAM", None)

    def run(*args):
        return subprocess.check_output(args, cwd=repo, env=env, text=True)

    def tm(*args):
        return run("tmux", "-S", tmp + "/socket", "-f", "/dev/null", *args)

    run("git", "init", "-b", "main")
    run("git", "config", "user.name", "River")
    run("git", "config", "user.email", "river@example.org")
    for i in range(32):
        (repo / "中文.txt").write_text(str(i))
        run("git", "add", ".")
        run("git", "commit", "-qm", ("a" if i % 2 else "") + "边框测试" * 18)

    def capture():
        return [list(cells(line)) for line in tm("capture-pane", "-p").splitlines()]

    def check(title, width, height, size):
        w, h = min(width, size[0]), min(height - 3, size[1])
        x, y = (width - w) // 2, 1 + (height - 3 - h) // 2
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            frame = capture()
            if len(frame) == height and title in "".join(frame[y]):
                break
            time.sleep(0.05)
        else:
            raise AssertionError((width, title, ["".join(r)[:70] for r in frame[:8]]))
        time.sleep(0.35)
        frame = capture()
        ansi = tm("capture-pane", "-p", "-e").splitlines()
        assert all("48;2;23;27;22" not in row for row in ansi[y : y + h])
        for col, expected in [
            (x, "╭" + "│" * (h - 2) + "╰"),
            (x + w - 1, "╮" + "│" * (h - 2) + "╯"),
        ]:
            actual = "".join(
                (r[col] or "!") if col < len(r) else " " for r in frame[y : y + h]
            )
            assert actual == expected, (renderer, title, width, col, actual, expected)
        print(renderer, width, title, "OK")

    def text_under_popup():
        # The central slice is within the long Chinese subject, outside the
        # image columns and any dates or live status text.
        return [row[17:42] for row in capture()[5:20]]

    for renderer in sys.argv[2:] or ("ascii", "sixel"):
        try:
            tm(
                "new",
                "-d",
                "-x",
                "135",
                "-y",
                "34",
                binary,
                "--graph-renderer",
                renderer,
                "--no-update-check",
            )
            time.sleep(1)
            original = text_under_popup()
            assert any("边" in row for row in original), renderer
            # Cover both halves of wide glyphs. A second right-click moves
            # the menu to the lower edge without an intervening close.
            for x, y in [(23, 6), (24, 30)]:
                tm("send-keys", "-l", f"\033[<2;{x+1};{y+1}M\033[<2;{x+1};{y+1}m")
                time.sleep(0.4)
                frame = capture()
                top = next(i for i, r in enumerate(frame) if "┌" in r[x-1:x+1])
                assert frame[top].index("┌", x-1) in (x-1, x)
                x = frame[top].index("┌", x-1)
                bottom = next(i for i, r in enumerate(frame) if r[x:x+1] == ["└"])
                assert (top if y == 6 else bottom) == y
                assert "复制提交哈希" in "".join(frame[top+1]), frame[top+1]
                right = frame[top].index("┐", x)
                for row in frame[top+1:bottom]:
                    assert (row[x], row[right]) in (("│", "│"), ("├", "┤")), row
                    if row[x] == "├":
                        assert set(row[x+1:right]) == {"─"}
                assert frame[bottom][right] == "┘"
                assert "Zoom" in "".join(frame[bottom-1][x:right]), frame[bottom-1]
                for edge in (top, bottom):
                    assert set(frame[edge][x+1:right]) == {"─"}
                assert sum("复制提交哈希" in "".join(r) for r in frame) == 1
            tm("send-keys", "Escape")
            time.sleep(0.4)
            assert text_under_popup() == original, (renderer, "menu content not restored")
            for key, title, size in [
                ("F8", "Repository Insights", (98, 32)),
                ("F5", "Commit inspector", (72, 24)),
                ("C-p", "Kael  /  Gitoui", (68, 18)),
                ("F6", "Timeline", (94, 28)),
                ("author", "Author history", (124, 36)),
            ]:
                if key == "author":
                    tm("send-keys", "C-p", "author")
                    time.sleep(0.15)
                    tm("send-keys", "Enter")
                else:
                    tm("send-keys", key)
                for width in (135, size[0] + 2, size[0] - 6, 134, 135):
                    tm("resize-window", "-x", str(width))
                    check(title, width, 34, size)
                tm("send-keys", "Escape")
                deadline = time.monotonic() + 3
                while text_under_popup() != original:
                    if time.monotonic() >= deadline:
                        raise AssertionError((renderer, title, "content not restored"))
                    time.sleep(0.05)
            if renderer == "ascii":
                # Use only disposable panes on this test's private socket.
                pane = tm("display", "-p", "#{pane_id}").strip()

                def action(key, label):
                    tm("send-keys", "-t", pane, "-l", "\033[<2;24;7M\033[<2;24;7m")
                    time.sleep(0.25)
                    menu = tm("capture-pane", "-t", pane, "-p")
                    assert label in menu, menu
                    tm("send-keys", "-t", pane, key)
                    time.sleep(0.35)

                def state(fmt):
                    return tm("display", "-p", "-t", pane, fmt).strip()

                tm("split-window", "-dh", "-t", pane, "sleep 60")
                assert state("#{window_panes}") == "2"
                action("z", "Zoom")
                assert state("#{window_zoomed_flag}") == "1"
                action("z", "Unzoom")
                assert state("#{window_zoomed_flag}") == "0"
                if state("#{pane_floating_flag}") == "0":
                    action("f", "Float")
                    assert state("#{pane_floating_flag}") == "1"
                    action("t", "Tile")
                    assert state("#{pane_floating_flag}") == "0"
                print("tmux pane actions OK")
        finally:
            subprocess.run(
                ["tmux", "-S", tmp + "/socket", "kill-server"],
                env=env,
                stderr=subprocess.DEVNULL,
            )
