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

        def footer(frame, width):
            rule = frame.splitlines()[-2]
            assert len(rule) == width and re.fullmatch(r"╰?[─┴]+╯?", rule), rule
            return rule

        def detail_frame(frame, width=190):
            rule = footer(frame, width)
            top = next(line for line in frame.splitlines() if "┬" in line and "───" in line)
            assert rule.count("┴") == top.count("┬") == 1, (top, rule)
            x = rule.index("┴")
            assert top[x] == "┬" and frame.splitlines()[-3][x] == "│", frame

        first = snap("list")
        divider = footer(first, 190)
        assert divider.startswith("╰") and divider.endswith("╯"), divider
        assert [i for i, ch in enumerate(divider) if ch == "┴"] == [25, 150], divider
        assert (
            "Inspector" in first
            and "References" in first
            and "FEAT first" in first
            and "PERF optimize" in first
            and "FIX scroll" in first
        )
        assert "Graph" in first.splitlines()[1]
        assert "gitoui" in first.splitlines()[0]
        assert "" in first.splitlines()[2]
        assert "  main" in first and "⎇  topic" in first and "󰅣  origin/topic" in first
        assert "  v1.0" in first and " v1.0" in first
        assert "  main    v2.0  " in first.splitlines()[2], first
        assert " ⎇ topic|origin  PERF" in first, first
        assert "  v1.1  DOCS" in first, first
        colors = tm("capture-pane", "-p", "-e").splitlines()
        def icon_color(line, icon):
            # tmux may insert style resets between the icon and its label.
            prefix = line.split(icon, 1)[0]
            return re.findall(r"38;2;(\d+;\d+;\d+)m", prefix)[-1]

        head_color = icon_color(colors[2], " main")
        assert icon_color(colors[2], " v2.0") == head_color, colors[2]
        sidebar_tag = next(row for row in colors if "" in row and "  v2.0" in row)
        assert icon_color(sidebar_tag, "") == head_color, sidebar_tag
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
        # A combined badge has distinct local and remote click targets.
        topic_y, topic_row = next(
            (i, row) for i, row in enumerate(first.splitlines()) if "topic|origin" in row
        )
        topic_x = topic_row.index("topic|origin")
        click(topic_x, topic_y, 2)
        local = snap("local-menu")
        assert "删除本地分支" in local and "合并 topic 到当前分支" in local, local
        esc()
        click(topic_x + 7, topic_y, 2)
        remote = snap("remote-menu")
        assert "删除远程分支" in remote and "拉取到当前分支" in remote, remote
        assert "合并 origin/topic 到当前分支" in remote, remote
        key("Down", "Enter")
        delete = snap("remote-delete")
        assert "Remote branch" in delete and "origin/topic" in delete, delete
        key("Enter")
        assert "删除远程分支" in snap("remote-confirm")
        esc()
        assert git("rev-parse", "origin/topic") == git("rev-parse", "topic")
        click(first.splitlines()[2].index(" main"), 2, 2)
        current = snap("head-menu")
        assert "推送分支" in current and "删除本地分支" not in current, current
        tag_x = first.splitlines()[2].index(" v2.0")
        click(tag_x, 2, 2)
        tag = snap("tag-menu")
        assert all(label in tag for label in ("推送标签", "删除标签", "复制标签名")), tag
        click(tag_x + 4, 5)  # separator
        assert "推送标签" in snap("tag-separator")
        click(tag_x + 4, 3)
        push_tag = snap("push-tag")
        assert "Push Tag" in push_tag and "v2.0" in push_tag, push_tag
        key("Enter")
        refreshed = snap("pushed-tag")
        for _ in range(6):
            if "origin/topic" in refreshed:
                break
            refreshed = snap("refreshing-refs")
        assert "origin/topic" in refreshed, refreshed
        assert git("--git-dir", str(base / "remote.git"), "tag") == "v2.0\n"
        assert git("rev-parse", "origin/main") != original
        click(55, 8, 2)
        commit_menu = snap("menu")
        assert all(label in commit_menu for label in (
            "复制提交哈希", "复制提交信息", "重置分支", "创建分支", "添加标签",
            "Checkout", "Cherry Pick", "Revert", "到当前分支",
        )), commit_menu
        assert "Zoom" in commit_menu
        assert not any(label in commit_menu for label in (
            "Horizontal Split", "Vertical Split", "Swap Up", "Swap Down",
            "Swap Marked", "Kill Pane", "Respawn Pane", " Mark ",
        )), commit_menu
        top = next(i for i, line in enumerate(commit_menu.splitlines()) if "复制提交哈希" in line) - 1
        menu_colors = tm("capture-pane", "-p", "-e").splitlines()
        assert "38;2;72;83;62" in menu_colors[top], menu_colors[top]
        assert "48;2;24;33;42" in menu_colors[top+1], menu_colors[top+1]
        assert "38;2;177;233;105" in menu_colors[top+1], menu_colors[top+1]
        assert "  创建分支" in commit_menu and "  添加标签" in commit_menu
        assert "38;2;72;83;62" in menu_colors[top+3], menu_colors[top+3]
        hover(62, top + 9)  # Cherry Pick, below two dividers
        time.sleep(0.15)
        key("Enter")
        cherry = snap("pick-target")
        assert "Cherry Pick" in cherry and first.splitlines()[8].split("River")[1].split()[0] in cherry, cherry
        esc()
        click(55, 8, 2)
        assert "复制提交哈希" in snap("reopen")
        click(10, 10)
        assert "复制提交哈希" not in snap("outside")
        click(55, 7)
        time.sleep(0.12)
        click(55, 7)
        compare = snap("compare")
        assert "Compare" in compare
        divider = footer(compare, 190)
        assert divider.startswith("╰") and divider[56] == "┴", divider
        assert compare.splitlines()[-3][56] == "│", compare
        hover(10, 4)
        hovered = snap("compare-hover")
        assert hovered.splitlines()[-3] == compare.splitlines()[-3], hovered
        # Keep code on the last row. Both gutters and the central split
        # should join the footer even when the minimap takes two columns.
        tm("resize-window", "-x", "150", "-y", "12")
        short = snap("compare-short")
        rule = footer(short, 150)
        joins = [i for i, ch in enumerate(rule) if ch == "┴"]
        assert joins == [44, 50, 96, 102], (joins, short)
        tm("resize-window", "-x", "190", "-y", "34")
        time.sleep(0.25)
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
            assert footer(text, width).count("┴") == (width >= 130) + (width >= 180)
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
        author = snap("filter")
        assert "Author history" in author and "River  <r@example.org>" in author, author
        assert "17 commits" in author and "1 合并" in author and "近 30 天" in author, author
        if ascii_graph:
            lines = author.splitlines()
            first_row = next(i for i, line in enumerate(lines) if "/17  全部" in line) + 1
            graph = [line[37:44] for line in lines[first_row:first_row + 13]]
            assert "◇" in graph[0] and any("│" in line for line in graph), graph
            assert any("─" in line for line in graph), graph
        assert "MERGE" in author and "FIX" in author, author
        # Inspect only the popup, not the main list visible behind it.
        def check_author_badges(frame):
            rows = frame.splitlines()
            start = next(i for i, line in enumerate(rows) if "/17  全部" in line) + 1
            # Two marker cells, two full lanes and a two-cell gap before the date.
            first = rows[start]
            lane = 3 if ascii_graph else 2
            date_x = (190 - 124) // 2 + 2 + 2 + 2 * lane + 2
            assert first[date_x - 2:date_x + 5] == "  Today", first
            messages = []
            for ref in ("v2.0", "v1.1", "topic"):
                sha = git("rev-parse", ref)[:7]
                row = next(line for line in rows[start:] if sha in line)
                messages.append(row.split(sha, 1)[1].split("│", 1)[0])
            merge, docs, perf = messages
            # The short SHA has two trailing spaces. Each tag includes
            # its own icon padding; an untagged row starts with the type.
            assert merge.startswith("    v2.0  MERGE Merge branch"), merge
            assert docs.startswith("    v1.1  DOCS usage"), docs
            assert perf.startswith("  PERF optimize"), perf

        check_author_badges(author)
        history_colors = tm("capture-pane", "-p", "-e").splitlines()
        merge_row = next(row for row in history_colors if "MERGE" in row and " v2.0" in row)
        assert icon_color(merge_row, " v2.0") == head_color, merge_row
        assert "17 次提交" in author, author
        heading = next(i for i, line in enumerate(author.splitlines()) if "近 30 天" in line)
        assert "按星期提交" in author.splitlines()[heading], author
        grid_start = heading + 1
        assert "/17  全部" in author.splitlines()[grid_start + 7], author
        grid = author.splitlines()[grid_start:grid_start + 7]
        tile = "\U000f0764"  # Nerd Fonts md-square
        assert sum(line.count(tile) for line in grid) == 30, grid
        assert all(" ".join([tile] * 4) in line for line in grid), grid
        hover(43, grid_start)
        assert re.search(r"\d{4}-\d{2}-\d{2}  \d+ 次提交", snap("author-recent-day"))
        assert "按星期提交" in author and "100.0%" in author, author
        bars = tm("capture-pane", "-p", "-e").splitlines()[grid_start:grid_start + 7]
        peak = next(line for line in bars if "100.0%" in line)
        assert re.search(r"\x1b\[1m(?:\x1b\[[0-9;]+m)*━+", peak), peak
        hover(63, grid_start)
        assert re.search(r"周一  \d+ 次提交  ·  \d+ 活跃日", snap("author-weekday"))
        key("h")
        whole = snap("author-all")
        assert "全部历史" in whole and "17 次提交" in whole and "/17  全部" in whole, whole
        switch_row = next(i for i, line in enumerate(whole.splitlines()) if "全部历史" in line)
        day_row = next(
            y for y in range(switch_row + 2, switch_row + 9)
            if tile in whole.splitlines()[y]
        )
        hover(41, day_row)
        assert re.search(r"\d{4}-\d{2}-\d{2}  \d+ 次提交", snap("author-day"))
        click(39, switch_row)
        assert "近 30 天" in snap("author-recent")
        key("Tab")
        assert "/16  非合并" in snap("author-no-merges")
        key("/", "PERF")
        untagged = snap("author-no-tags")
        topic_sha = git("rev-parse", "topic")[:7]
        assert f"{topic_sha}  PERF optimize" in untagged, untagged
        key("C-u", "FIX")
        assert "/4  非合并" in snap("author-search")
        key("xyz")
        assert "没有匹配的提交" in snap("author-empty")
        key("C-u", "Tab", original[:10])
        sha_result = snap("author-sha")
        # Sixel may still be repainting the full graph after Ctrl-U and Tab.
        deadline = time.monotonic() + 4
        while "1/1  全部" not in sha_result and time.monotonic() < deadline:
            time.sleep(0.1)
            sha_result = tm("capture-pane", "-p")
        assert "1/1  全部" in sha_result, sha_result
        def author_width(frame):
            top = next(line for line in frame.splitlines() if "╭ Author history " in line)
            start = top.index("╭ Author history ")
            return top.index("╮", start) - start + 1

        assert author_width(sha_result) == 124
        key("F4")
        full = snap("author-max")
        assert author_width(full) == 190 and "1/1  全部" in full and "F4 还原" in full, full
        key("F4")
        assert author_width(snap("author-restore")) == 124
        tm("resize-window", "-x", "40", "-y", "9")
        compact = snap("author-compact")
        assert "Author history" in compact and original[:7] in compact, compact
        tm("resize-window", "-x", "190", "-y", "34")
        time.sleep(0.18)
        key("F5")
        assert "Commit inspector" in snap("author-inspect")
        esc()
        key("C-p", "author")
        time.sleep(0.15)
        key("Enter")
        time.sleep(0.15)
        key("/", "xyz")
        esc()
        restored = snap("author-restored")
        assert "1/17  全部" in restored, restored
        key("-")
        assert author_width(snap("author-smaller")) == 116
        key("+")
        assert author_width(snap("author-larger")) == 124
        key("0")
        time.sleep(0.15)
        # The 124 x 31 centred popup ends at (156, 31), zero-based.
        for event in ("0;157;32M", "32;150;30M", "0;150;30m"):
            tm("send-keys", "-l", "\033[<" + event)
            time.sleep(0.07)
        dragged = snap("author-drag")
        assert author_width(dragged) == 110 and "1/17  全部" in dragged, dragged
        key("0")
        restored = snap("author-reset")
        assert author_width(restored) == 124
        check_author_badges(restored)
        row = next(i for i, line in enumerate(restored.splitlines()) if "▸" in line and "MERGE" in line)
        click(75, row + 1)
        jumped = snap("author-click")
        assert "Author history" not in jumped and "" in jumped.splitlines()[3], jumped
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
        click(76, 2)
        time.sleep(0.2)
        key("Enter")
        head_detail = snap("head-detail")
        detail_frame(head_detail)
        assert "Refs:   main    v2.0" in head_detail and "HEAD ->" not in head_detail, head_detail
        esc()
        click(76, 3)
        time.sleep(0.2)
        key("Enter")
        detail = snap("detail")
        detail_frame(detail)
        assert "Refs:   v1.1" in detail, detail
        key("Tab")
        preview = snap("detail-preview")
        detail_frame(preview)
        assert "Refs:   v1.1" in preview, preview
        key("Tab")
        time.sleep(0.2)
        key("Enter")
        text = snap("diff")
        footer(text, 190)
        assert "Diff:" in text and "def demo()" in text and "lines unchanged" in text
        click(189, 28)
        snap("minimap")
        assert not git("status", "--porcelain")
        assert git("rev-parse", "HEAD") == original
        esc()
        esc()
        if ascii_graph:
            # Move the selection off v1.1 so its normal graph node is visible.
            click(76, 2)
            time.sleep(0.2)
            key("P")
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

        pending = d / "pending.txt"
        pending.write_text("new file\n")
        tm("resize-window", "-x", "190", "-y", "34")
        tm(
            "new-window", "-c", str(d), binary,
            "--graph-renderer", "ascii" if ascii_graph else "sixel",
            "--no-update-check",
        )
        snap("dirty-list")
        key("Home", "Enter")
        for width in (190, 183):
            tm("resize-window", "-x", str(width), "-y", "34")
            frame = snap(f"uncommitted-{width}")
            assert "Uncommitted Details" in frame and "Git Actions" in frame, frame
            detail_frame(frame, width)
    finally:
        sp.run(["tmux", "-S", tmp + "/test", "kill-server"], env=e, stderr=sp.DEVNULL)
