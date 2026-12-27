"""Reuse a local tmux pane only when its foreground job holds the thread lock."""

from contextlib import closing
from codex_data import latest, uri
import os
import json
from pathlib import Path
import re
import sqlite3
import subprocess

UUID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"


def requested(home, argv):
    if len(argv) != 2 or argv[0] != "resume":
        return None
    if re.fullmatch(UUID, argv[1]):
        return argv[1]
    if argv[1] != "--last":
        return None
    try:
        path = latest(home, "state_")
        if not path:
            return None
        db = uri(path)
        with closing(sqlite3.connect(db, uri=True, timeout=0.2)) as conn:
            rows = conn.execute(
                """select id,updated_at_ms,recency_at_ms from threads
                where cwd=? and archived=0 and source in ('cli','vscode')
                order by updated_at_ms desc limit 2""",
                (os.getcwd(),),
            ).fetchall()
            recent = conn.execute(
                """select id from threads where cwd=? and archived=0
                and source in ('cli','vscode')
                order by recency_at_ms desc,updated_at_ms desc limit 1""",
                (os.getcwd(),),
            ).fetchone()
        if rows and recent and rows[0][0] == recent[0] and (len(rows) == 1 or rows[0][1] != rows[1][1]):
            return rows[0][0]
    except (OSError, sqlite3.Error):
        pass
    return None


def owner(home, uid):
    if not uid or not re.fullmatch(UUID, uid):
        return None
    try:
        st = (home / "thread-writer-locks" / (uid + ".lock")).stat()
        key = f"{os.major(st.st_dev):02x}:{os.minor(st.st_dev):02x}:{st.st_ino}"
        with open("/proc/locks") as locks:
            for line in locks:
                fields = line.split()
                if len(fields) >= 6 and fields[3] == "WRITE" and fields[5] == key:
                    return int(fields[4])
    except (OSError, ValueError):
        pass
    return None


def reuse(home, uid, tmux, client=None):
    pid = owner(home, uid)
    if pid is None:
        return False
    # A shared daemon accepts multiple clients, including background resumes.
    try:
        info = json.loads((home / "app-server-daemon/daemon.pid").read_text())
        if info.get("pid") == pid and pid > 0:
            return False
    except (OSError, ValueError, AttributeError):
        pass
    try:
        if pid > 0:
            tty = os.readlink(f"/proc/{pid}/fd/0")
            group = os.getpgid(pid)
            rows = tmux("list-panes", "-a", "-F", "#{pane_id} #{pane_tty} #{pane_pid}")
            for row in rows.splitlines():
                pane, device, leader = row.split()
                if device != tty or not tty.startswith("/dev/pts/"):
                    continue
                stat = Path("/proc", leader, "stat").read_text().rsplit(")", 1)[1].split()
                if int(stat[5]) != group or owner(home, uid) != pid:
                    continue
                tmux("switch-client", *(["-c", client] if client else []), "-t", pane)
                return True
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        pass
    if owner(home, uid) is None:
        return False
    raise ValueError(f"会话 {uid} 正在其他终端或应用中使用，未重复启动。请先在原窗口退出该会话。")
