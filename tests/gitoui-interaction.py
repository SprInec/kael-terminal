"""Exercise a built Gitoui in an isolated repository and tmux server.

python3 tests/gitoui-interaction.py /path/to/gitoui [ascii|sixel]
"""

import os
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path

config = Path(__file__).resolve().parents[1] / "config/gitoui"
binary = str(Path(sys.argv[1]).resolve())
with tempfile.TemporaryDirectory() as tmp:
    base = Path(tmp)
    d = base / "repo"
    d.mkdir()
    shutil.copytree(config, Path(tmp) / "config/gitoui")
    e = dict(
        os.environ,
        HOME=tmp,
        XDG_CONFIG_HOME=tmp + "/config",
        XDG_CACHE_HOME=tmp,
        GIT_CONFIG_GLOBAL="/dev/null",
        GIT_CONFIG_NOSYSTEM="1",
        SHELL="/bin/bash",
        LC_ALL="C.UTF-8",
    )
    for k in list(e):
        if k.startswith("GIT_") and k not in (
            "GIT_CONFIG_GLOBAL",
            "GIT_CONFIG_NOSYSTEM",
        ):
            e.pop(k)
    for k in (
        "TMUX",
        "TMUX_PANE",
        "NO_COLOR",
        "TERM_PROGRAM",
        "GITHUB_TOKEN",
        "GH_TOKEN",
    ):
        e.pop(k, None)

    def run(*args):
        return sp.check_output(args, cwd=d, env=e, text=True, stderr=sp.STDOUT)

    def git(*a):
        return run("git", *a)

    git("init", "-b", "main")
    git("config", "user.name", "River")
    git("config", "user.email", "r@example.org")
    for i in range(16):
        if i == 7:
            git("switch", "-c", "topic")
        if i == 11:
            git("switch", "main")
        f = d / ("docs.md" if 7 <= i < 11 else "main.py")
        f.write_text(
            'def demo():\n    print("中文 '
            + str(i)
            + '")\n'
            + "    # sample\n" * 35
            + "    return "
            + str(i)
            + "\n"
        )
        git("add", ".")
        git(
            "commit",
            "-m",
            ["feat: first", "fix: scroll", "perf: optimize", "docs: usage"][i % 4],
        )
        if i == 5:
            git("tag", "v1.0")
    git("tag", "v1.1")
    git("merge", "topic", "--no-edit")
    git("tag", "v2.0")
    git("init", "--bare", str(base / "remote.git"))
    git("remote", "add", "origin", str(base / "remote.git"))
    git("push", "origin", "topic")
    git("push", "origin", "main~4:refs/heads/main")
    git("branch", "--set-upstream-to=origin/main", "main")
    ascii_graph = len(sys.argv) < 3 or sys.argv[2] == "ascii"
    original = git("rev-parse", "HEAD")

    def tm(*a):
        return run("tmux", "-S", tmp + "/test", "-f", "/dev/null", *a)

    def snap(name):
        time.sleep(1.35 if name == "hover" else 0.55)
        rows = tm("capture-pane", "-p")
        print(name, "·", rows.splitlines()[4][:55])
        assert tm("display", "-p", "#{pane_dead}").strip() == "0", rows
        return rows

    def key(*a):
        tm("send-keys", *a)

    try:
        tm(
            "new",
            "-d",
            "-x",
            "190",
            "-y",
            "34",
            binary,
            "--graph-renderer",
            sys.argv[2] if len(sys.argv) > 2 else "ascii",
            "--no-update-check",
        )
        tm("set", "remain-on-exit", "on")
        time.sleep(0.4)

        def click(x, y, b=0):
            tm("send-keys", "-l", f"\033[<{b};{x+1};{y+1}M\033[<{b};{x+1};{y+1}m")

        def hover(x, y):
            tm("send-keys", "-l", f"\033[<35;{x+1};{y+1}M")

        def focus(active):
            tm("send-keys", "-l", "\033[I" if active else "\033[O")

        def esc():
            key("Escape")
            time.sleep(0.16)

        first = snap("list")
        divider = first.splitlines()[-2]
        assert divider.count("╰") == divider.count("╯") == 2, divider
        assert (
            "Inspector" in first
            and "References" in first
            and "FEAT" in first
            and "PERF" in first
        )
        assert "Graph" in first.splitlines()[1]
        assert "gitoui" in first.splitlines()[0]
        assert "" in first.splitlines()[2]
        assert "  topic" in first and "󰅣  origin/topic" in first
        assert "  v1.0" in first and " v1.0" in first
        colors = tm("capture-pane", "-p", "-e").splitlines()
        topic = next(row for row in colors if "topic|origin" in row)
        # Inactive branch text uses half of each theme channel, rounded up.
        assert "38;2;110;115;106m optimize" in topic, topic
        assert "38;2;83;94;70mRiver" in topic, topic
        assert re.search(r"38;2;97;108;69m[0-9a-f]{7}", topic), topic
        assert re.search(r"38;2;73;79;67m\d{2}/\d{2}/\d{4}", topic), topic
        assert any("38;2;220;229;211m optimize" in row for row in colors)
        if ascii_graph:
            assert "┃" not in topic, topic
            # Tag badges stay visible but never change the graph node.
            assert " v2.0" in first.splitlines()[2] and "◇" in first.splitlines()[2], first
            assert " v1.1" in first.splitlines()[3] and "○" in first.splitlines()[3], first
            assert "●" in next(row for row in first.splitlines() if " v1.0" in row), first
            assert "●" in next(row for row in first.splitlines() if "topic|origin" in row), first
        file_row = next(i for i, row in enumerate(first.splitlines()) if "docs.md" in row)
        hover(160, file_row)
        files = snap("file-hover")
        assert files.count("docs.md") == first.count("docs.md"), files
        # Moving the cursor must leave the entire comparison highlight intact.
        def comparison_marker():
            row = tm("capture-pane", "-p", "-e").splitlines()[2]
            assert "" in row and "" in row, row
            return row[row.index(""):row.index("") + 1]

        key("Space")
        snap("mark")
        marked = comparison_marker()
        key("Down")
        moved = snap("marked-away")
        if ascii_graph:
            assert "○" in moved.splitlines()[3], moved
        assert comparison_marker() == marked
        assert "" in moved.splitlines()[3]
        esc()
        assert "" not in snap("unmark").splitlines()[2]
        key("Home")
        key("C-p")
        assert "Kael  /  Gitoui" in snap("palette")
        focus(False)
        assert "Kael  /  Gitoui" in snap("inactive-palette")
        focus(True)
        key("insight")
        time.sleep(0.18)
        key("Enter")
        stats = snap("insights")
        assert "17 commits" in stats and "main.py" in stats
        key("Right")
        assert "Authors" in snap("authors")
        esc()
        key("F6")
        assert "Timeline" in snap("fold")
        esc()
        baseline = snap("before-hover").count(" file")
        hover(50, 7)
        focus(False)
        assert snap("cancel-pending").count(" file") == baseline
        hover(51, 8)
        assert snap("inactive-motion").count(" file") == baseline
        focus(True)
        assert snap("refocus").count(" file") == baseline
        hover(50, 7)
        hovered = snap("hover")
        assert hovered.count(" file") == baseline, hovered
        focus(False)
        assert snap("blur-hover").count(" file") == baseline
        focus(True)
        hover(50, 1)
        time.sleep(0.2)
        click(12, 3, 2)
        assert "删除本地分支" in snap("branches")
        esc()
        click(55, 8, 2)
        assert "Commit actions" in snap("menu")
        esc()
        click(55, 7)
        time.sleep(0.12)
        click(55, 7)
        compare = snap("compare")
        assert "Compare" in compare
        divider = compare.splitlines()[-2]
        assert divider.startswith("╰") and "╯" in divider, divider
        hover(10, 4)
        hovered = snap("compare-hover")
        assert hovered.splitlines()[-3] == compare.splitlines()[-3], hovered
        esc()
        tm("send-keys", "-l", "\033[<0;26;9M")
        time.sleep(0.04)
        tm("send-keys", "-l", "\033[<32;32;9M")
        time.sleep(0.04)
        tm("send-keys", "-l", "\033[<0;32;9m")
        assert snap("drag").splitlines()[1].index("Graph") != first.splitlines()[
            1
        ].index("Graph")
        for width in [150, 108, 76, 190]:
            tm("resize-window", "-x", str(width))
            text = snap("size" + str(width))
            assert text.splitlines()[0].rstrip().endswith("gitoui")
            assert text.count("gitoui") == 1
            assert ("Inspector" in text) == (width >= 130)
            assert ("References" in text) == (width >= 180)
        key("F4")
        assert "Inspector" not in snap("zoom")
        key("F4")
        assert "Inspector" in snap("restore")
        key("F5")
        assert "Commit inspector" in snap("focus")
        esc()
        key("C-p")
        key("author")
        time.sleep(0.15)
        key("Enter")
        assert "Author history" in snap("filter")
        esc()
        key("C-p")
        key("reset")
        time.sleep(0.13)
        key("Enter")
        assert "Reset to:" in snap("reset")
        key("Enter")
        assert "Confirm Git operation" in snap("guard")
        key("n")
        time.sleep(0.23)
        assert git("rev-parse", "HEAD") == original
        key("Home")
        time.sleep(0.15)
        key("Down", "Enter")
        snap("detail")
        key("Enter")
        text = snap("diff")
        assert "Diff:" in text and "def demo()" in text and "lines unchanged" in text
        click(189, 28)
        snap("minimap")
        assert not git("status", "--porcelain")
        assert git("rev-parse", "HEAD") == original
        esc()
        esc()
        if ascii_graph:
            key("Home", "P")
            pushed = snap("push")
            assert git("rev-parse", "refs/remotes/origin/main") == original, pushed
            assert " v1.1" in pushed.splitlines()[3] and "●" in pushed.splitlines()[3], pushed
        for width, height in [(65, 14), (40, 9), (100, 28)]:
            tm("resize-window", "-x", str(width), "-y", str(height))
            time.sleep(0.13)
            key("C-p")
            snap("tiny" + str(width))
            esc()
        assert not git("status", "--porcelain")
    finally:
        sp.run(["tmux", "-S", tmp + "/test", "kill-server"], env=e, stderr=sp.DEVNULL)
