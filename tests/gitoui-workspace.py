"""Exercise Kael workspace navigation and management against disposable Git data."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

binary = str(Path(sys.argv[1]).resolve())
renderer = sys.argv[2] if len(sys.argv) > 2 else "ascii"
with tempfile.TemporaryDirectory() as tmp:
    base = Path(tmp)
    repo = base / "sample"
    repo.mkdir()
    shutil.copytree(
        Path(__file__).resolve().parents[1] / "config/gitoui", base / "config/gitoui"
    )
    env = dict(
        HOME=tmp,
        PATH=os.environ["PATH"],
        XDG_CONFIG_HOME=tmp + "/config",
        XDG_CACHE_HOME=tmp,
        SHELL="/bin/bash",
        GIT_CONFIG_NOSYSTEM="1",
        LC_ALL="C.UTF-8",
        TERM="xterm-256color",
    )

    def run(*args):
        return subprocess.check_output(args, cwd=repo, env=env, text=True).strip()

    def git(*args):
        return run("git", *args)

    git("init", "-qb", "main")
    git("config", "user.name", "Kael")
    git("config", "user.email", "test@example.org")
    (repo / "src").mkdir()
    file = repo / "src/demo file.py"
    (repo / "old.py").write_text("old version\n")
    git("add", ".")
    git("commit", "-qm", "initial path")
    git("mv", "old.py", "src/demo file.py")
    git("commit", "-qm", "rename")
    for i in range(40):
        file.write_text(f'print("速度{i}，距离{i}")\n')
        git("add", ".")
        git("commit", "-qm", ("fix" if i % 2 else "feat") + f": test | {i}")
    head = git("rev-parse", "HEAD")
    git("remote", "add", "origin", str(repo))
    git("update-ref", "refs/remotes/origin/main", "HEAD~10")
    git("branch", "--set-upstream-to=origin/main")
    git("tag", "v1", "HEAD~20")
    git("worktree", "add", "-qb", "topic", str(base / "side tree"), "HEAD~10")
    file.write_text("temporary\n")
    git("stash", "push", "-qm", "safety check")

    def tm(*args):
        return run("tmux", "-S", tmp + "/socket", "-f", "/dev/null", *args)

    def key(*args):
        tm("send-keys", *args)
        time.sleep(0.18)

    def check(*words):
        until = time.monotonic() + 5
        while time.monotonic() < until:
            rows = tm("capture-pane", "-p")
            if all(word in rows for word in words):
                print(renderer, words)
                return rows
            time.sleep(0.08)
        raise AssertionError((words, rows))

    try:
        tm(
            "new",
            "-d",
            "-x",
            "160",
            "-y",
            "32",
            binary,
            "--graph-renderer",
            renderer,
            "--no-update-check",
        )
        tm("set", "remain-on-exit", "on")
        first = check("F9 search", " main   10   0", "HEAD  ⎇ main   10", " ┃ │")
        # The rail has a blank cell on either side. Dense landmarks are
        # hidden until hover and must never replace the Inspector border.
        assert all(
            " ┃ │" in line or " │ │" in line for line in first.splitlines()[2:-2]
        ), first
        assert "▪" not in first and "┊" not in first, first
        tm("send-keys", "-l", "\033[<35;119;16M")
        check("Tag  #22", git("rev-parse", "--short", "v1"))
        tm("send-keys", "-l", "\033[<0;119;16M")
        check("22 / 43")
        # Drag outside the track and reach the oldest commit, then release.
        tm("send-keys", "-l", "\033[<32;115;31M")
        check("43 / 43")
        tm("send-keys", "-l", "\033[<0;115;31m")
        check("F9 search")
        tm("send-keys", "-l", "\033[<0;118;30M")
        time.sleep(0.12)
        tm("send-keys", "-l", "\033[<32;121;2M")
        check("1 / 43")
        tm("send-keys", "-l", "\033[<0;121;2m")
        check("F9 search")
        key("F7")
        check("Branch Focus", "First parent")
        key("Tab")
        check("All ancestors")
        key("Escape")
        key("F9")
        check("Smart Search")
        key('author:Kael type:fix path:"src/demo file.py" branch:main since:7d')
        key("C-s")
        check("已保存")
        key("C-u", "C-r", "Enter")
        check("1/20", "test | 39")
        key("Down", "Enter")
        check("fix: test | 37")
        key("M-Left")
        check("1 / 43")
        key("M-Right")
        check("fix: test | 37")
        key("F5", "t")
        check("File Tree", "src/")
        key("Enter")
        check("File Tree", "demo file.py")
        key("H")
        check("File history", "42 commits", "test | 39")
        key("End", "v")
        check("Source", "old.py", "old version")
        key("Escape")
        key("Home", "Down")
        key("b")
        check("Blame", "速度38")
        key("M-Left")
        check("File history")
        key("Space", "Down", "Space")
        check("Compare", "demo file.py")
        key("Escape")
        key("F10")
        check("Branch Manager", "topic", "merged")
        key("Down", "Space")
        check("★")
        key("Tab")
        check("Reflog · HEAD", "HEAD@{0}")
        key("Tab")
        check("Stash Manager", "safety check")
        key("a")
        check("Confirm Git operation", "Apply stash")
        key("n")
        key("F10", "BTab")
        check("Worktree Manager", "side tree")
        key("d")
        check("不可执行")
        key("Escape")
        tm("resize-window", "-x", "42", "-y", "10")
        key("F10")
        check("Branch Manager")
        key("Escape")
        assert git("rev-parse", "HEAD") == head
        assert not git("status", "--porcelain")
        assert "safety check" in git("stash", "list")
        assert (base / "side tree").exists()
        # Execute only in this disposable repository. Applying must preserve
        # the stash and leave the currently checked-out branch unchanged.
        tm("resize-window", "-x", "160", "-y", "32")
        key("F10", "Tab", "Tab")
        check("Stash Manager", "safety check")
        key("a")
        check("Apply stash")
        key("y")
        check("1 unstaged")
        assert file.read_text() == "temporary\n"
        assert "safety check" in git("stash", "list")
        assert git("rev-parse", "HEAD") == head
        (base / "side tree" / "pending.txt").write_text("untracked")
        key("F10", "BTab")
        check("Worktree Manager", "dirty")
        key("Down", "d")
        check("不可执行")
        assert (base / "side tree" / "pending.txt").exists()
    finally:
        subprocess.run(["tmux", "-S", tmp + "/socket", "kill-server"], env=env)
