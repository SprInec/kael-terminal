"""Offline checks for the deployed launcher and the Tabby image helper."""

from contextlib import closing
import fcntl
import json
import os
from pathlib import Path
import pty
import sqlite3
import struct
import subprocess
import sys
import tempfile
import termios
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "config/tmux"))
try:
    import codex_resume as resume
finally:
    sys.path.pop(0)

UID = "01234567-1234-1234-1234-0123456789ab"


class SixelTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.env = dict(
            HOME=tmp.name,
            PATH="/usr/bin:/bin",
            TERM="tmux-256color",
            XDG_CONFIG_HOME=tmp.name + "/custom config",
            XDG_DATA_HOME=tmp.name + "/data",
            TABBY_CONFIG_DIRECTORY=tmp.name + "/tabby test",
            CODEX_HOME=tmp.name + "/codex",
        )
        self.plugin = self.home / "tabby test/plugins/local/tabby-tmux-capsule-alignment"
        self.launcher = self.home / "data/kael-terminal/bin/codex-sixel"

    def install(self, *args):
        subprocess.run(
            [ROOT / "install.sh", "--no-tui", *args],
            env=self.env,
            check=True,
            stdout=subprocess.DEVNULL,
            timeout=15,
        )

    def test_deployment(self):
        self.install("--only", "codex-sessions")
        self.assertTrue(os.access(self.launcher, os.X_OK))
        self.assertTrue((self.home / "custom config/tmux/codex_resume.py").is_file())
        self.assertFalse((self.plugin / "image-original.py").exists())
        self.install("--only", "path-links")
        helper = self.plugin / "image-original.py"
        self.assertTrue(helper.is_file())
        self.assertFalse((self.home / "codex/config.toml").exists())
        self.install("uninstall")
        self.assertFalse(helper.exists())
        self.assertFalse(self.launcher.exists())

    def test_foreground_exec_and_fallback(self):
        self.install("--only", "codex-sessions")
        binary = self.home / ".local/bin/codex"
        binary.parent.mkdir(parents=True)
        binary.write_text('#!/bin/sh\necho "$$ $TERM $* ${TMUX-unset}"\n')
        binary.chmod(0o755)
        tmux = self.launcher.with_name("tmux")
        tmux.write_text('#!/bin/sh\necho "1|$FEATURES|9|18"\n')
        tmux.chmod(0o755)
        self.env.update(TMUX="/tmp/kael-borders-sixel,13,0", TMUX_PANE="%2", FEATURES="sixel")
        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 80, 0, 0))

        def launch(*args):
            with subprocess.Popen(
                [self.launcher, *args], stdin=slave, stdout=slave, stderr=subprocess.PIPE, env=self.env
            ) as child:
                _, err = child.communicate(timeout=6)
                self.assertEqual(child.returncode, 0, err)
                return child.pid, os.read(master, 4096).decode().strip()

        pid, line = launch("resume", UID)
        self.assertEqual(line, f"{pid} tmux-sixel -c tui.fullscreen_transcript=true resume {UID} unset")
        self.assertIn("\x1bPq", launch("--check")[1])
        self.assertIn("tmux-256color exec hello /tmp/", launch("exec", "hello")[1])
        self.env["FEATURES"] = "RGB"
        self.assertIn("tmux-256color resume --last /tmp/", launch("resume", "--last")[1])

    def test_lock_and_daemon(self):
        lock = self.home / "thread-writer-locks" / (UID + ".lock")
        lock.parent.mkdir()
        call = Mock(return_value="%11 /dev/pts/7 123")
        with lock.open("w") as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            self.assertEqual(resume.owner(self.home, UID), os.getpid())
            with patch.object(os, "readlink", return_value="/dev/pts/7"), patch.object(
                Path,
                "read_text",
                side_effect=[FileNotFoundError(), f"123 (job) S 1 2 3 4 {os.getpgrp()}"],
            ):
                self.assertTrue(resume.reuse(self.home, UID, call, "client"))
                call.assert_called_with("switch-client", "-c", "client", "-t", "%11")
            with self.assertRaises(ValueError):
                resume.reuse(self.home, UID, lambda *args: "")
            daemon = self.home / "app-server-daemon/daemon.pid"
            daemon.parent.mkdir()
            daemon.write_text(json.dumps({"pid": os.getpid()}))
            self.assertFalse(resume.reuse(self.home, UID, call))
        self.assertIsNone(resume.owner(self.home, UID))

    def test_original_and_ambiguity(self):
        from PIL import Image

        self.install("--only", "path-links")
        home = Path(self.env["CODEX_HOME"])
        home.mkdir(exist_ok=True)
        path = self.home / "原 图.png"
        preview = self.home / "preview.png"
        image = Image.new("RGB", (180, 120), "white")
        image.paste("navy", (20, 12, 110, 80))
        image.save(path)
        image.resize((90, 60)).quantize(64).save(preview)
        with closing(sqlite3.connect(home / "state_9.sqlite")) as db:
            db.execute(
                "create table threads(id,cwd,source,archived,updated_at,updated_at_ms,recency_at_ms)"
            )
            db.execute("insert into threads values(?,?,'cli',0,1,1,1)", (UID, os.getcwd()))
            db.commit()
        self.assertEqual(resume.requested(home, ["resume", "--last"]), UID)
        history = home / "thread_history_2.sqlite"

        def reference(i, p):
            with closing(sqlite3.connect(history)) as db:
                db.execute(
                    "create table if not exists thread_items(thread_id,item_type,item_json,rollout_ordinal)"
                )
                db.execute(
                    "insert into thread_items values(?,'imageView',?,?)",
                    (UID, json.dumps({"path": str(p)}), i),
                )
                db.commit()

        def lookup():
            return subprocess.check_output(
                ["/usr/bin/python3", "-I", self.plugin / "image-original.py", preview],
                env=self.env,
                text=True,
                timeout=5,
            )

        reference(1, path)
        self.assertEqual(lookup(), str(path))
        copy = self.home / "second.png"
        copy.write_bytes(path.read_bytes())
        reference(2, copy)
        self.assertEqual(lookup(), str(copy))
        image.putpixel((0, 0), (254, 255, 255))
        image.save(copy)
        self.assertEqual(lookup(), "")
        path.unlink()
        copy.unlink()
        self.assertEqual(lookup(), "")
