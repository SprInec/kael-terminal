"""Exercise the actual ZLE widget in a private terminal, without a device."""
import fcntl
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import tempfile
import termios
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(shutil.which("zsh"), "needs Zsh")
class CompletionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        for name in ("projects", "profile 中文", "prototypes"):
            (self.home / name).mkdir()
        (self.home / "profile 中文/nested").mkdir()
        (self.home / "README.md").write_text("Hello Kael\n")
        (self.home / "README.txt").touch()
        for name in ["ssh", "ssh-agent", "ssh-keygen"]:
            (self.home / name).symlink_to("/bin/true")
        adb = self.home / "adb"
        adb.write_text("""#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$*" in
  *slow*) sleep 5 ;;
  *) sleep .1; printf 'alpha/\\nbeta/\\nnotes.txt\\n' ;;
esac
""")
        adb.chmod(0o755)
        self.pid, self.fd = pty.fork()
        if not self.pid:
            os.chdir(self.home)
            os.execve(shutil.which("zsh"), ["zsh", "-fi"], {
                "HOME": str(self.home), "PATH": f"{self.home}:/usr/bin:/bin",
                "TERM": "xterm-256color", "LANG": "C.UTF-8", "COLORTERM": "truecolor",
            })
        self.addCleanup(self.stop)
        self.resize(80)
        self.send(f"autoload -Uz compinit; compinit -D; source {ROOT}/config/zsh/completion.zsh; "
                  "function dump() { zle -M \"BUF=[$BUFFER]\" }; zle -N dump; "
                  "bindkey '^Xb' dump; PROMPT='ready> '\r")
        self.expect("ready> \x1b[K")

    def stop(self):
        os.close(self.fd)
        try:
            os.kill(self.pid, signal.SIGHUP)
        except ProcessLookupError:
            pass
        os.waitpid(self.pid, 0)

    def resize(self, cols):
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", 24, cols, 0, 0))

    def send(self, keys):
        os.write(self.fd, keys.encode())

    def expect(self, match, timeout=3):
        data = b""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if select.select([self.fd], [], [], .05)[0]:
                data += os.read(self.fd, 65536)
                # ZLE may repeat SGR escapes between characters on partial redraws.
                if match.encode() in re.sub(rb"\x1b\[[0-9;]*m", b"", data):
                    return data
        self.fail(f"Missing {match!r}: {data[-500:]!r}")

    def buffer(self, expected):
        self.send("\x18b")
        self.expect(f"BUF=[{expected}]")

    def test_filter_and_cancel(self):
        self.send("ssh\t\t")
        self.expect("远程登录")
        self.send("-ag\r")
        self.buffer("ssh-agent ")
        self.send("\x15ssh\t\t")
        self.expect("命令")
        self.send("-a\x1b")
        time.sleep(.12)
        self.buffer("ssh")

    def test_path_preview_and_navigation(self):
        self.send("cd pro\t\t")
        self.expect("预览")
        self.send("\x1b[C\r")
        self.buffer(r"cd profile\ 中文/nested/")
        self.send("\x15cat readme.m\t")
        self.buffer("cat README.md ")

    def test_narrow(self):
        self.resize(30)
        self.send("cd pro\t\t")
        frame = self.expect("╯")
        self.assertNotIn("预览".encode(), frame)
        self.send("\x1b[Z\r")
        self.buffer("cd prototypes/")

    def test_git(self):
        def git(*args):
            subprocess.run(["git", *args], cwd=self.home, check=True, capture_output=True)
        git("init", "-b", "main")
        git("-c", "user.name=test", "-c", "user.email=test@example.org",
            "commit", "--allow-empty", "-m", "initial")
        git("branch", "develop")
        self.send("git switch \t\t")
        self.expect("最近提交")
        self.expect("initial")
        self.send("\x1b[B\r")
        self.buffer("git switch main ")

    def test_adb(self):
        self.send("adb push README.m\t")
        self.buffer("adb push README.md ")
        self.assertFalse((self.home / "calls").exists())
        self.send("\x15adb -s demo pull /data/\t\t")
        self.expect("设备路径")
        self.send("\x1b[B\r")
        self.buffer("adb -s demo pull /data/beta/")
        self.send("\x15adb -s demo push README.md /data/a\t")
        self.buffer("adb -s demo push README.md /data/alpha/")
        calls = (self.home / "calls").read_text().splitlines()
        self.assertEqual(calls, ["-s demo shell ls -1p '/data/'"])

    def test_adb_timeout(self):
        self.send("adb pull /slow/\t\t")
        self.expect("查询失败或超时", timeout=2.5)
        self.buffer("adb pull /slow/")

    def test_adb_cancel(self):
        self.send("adb pull /slow/\t\t")
        time.sleep(.15)
        self.send("\x1b")
        self.send("\x18b")
        self.expect("BUF=[adb pull /slow/]", timeout=.65)

    def test_filename_is_not_an_expression(self):
        (self.home / "unusual $(touch HAZARD)").touch()
        self.send("cat unusual\t")
        self.buffer(r"cat unusual\ \$\(touch\ HAZARD\) ")
        self.assertFalse((self.home / "HAZARD").exists())

    def test_back_to_parent(self):
        self.send("cd pro\t\t")
        self.expect("预览")
        self.send("\x1b[C\x1b[D\x1b[B\r")
        self.buffer("cd projects/")

    def test_rows_fit(self):
        import unicodedata
        (self.home / ("pro" + "中文" * 22)).mkdir()
        self.resize(34)
        self.send("cd pro\t\t")
        frame = self.expect("╯")
        plain = re.sub(rb"\x1b\[[0-9;?]*[a-zA-Z]", b"", frame).decode()
        rows = re.findall("[╭│╰][^\\r\\n]*[╮│╯]", plain)
        self.assertGreaterEqual(len(rows), 6)
        lengths = {sum(2 if unicodedata.east_asian_width(c) in "FW" else 1 for c in row) for row in rows}
        self.assertEqual(len(lengths), 1, rows)
        self.assertLess(max(lengths), 33)

    def test_no_match_and_backspace(self):
        self.send("ssh\t\t")
        self.expect("命令")
        self.send("z")
        self.expect("没有匹配项")
        self.send("\x7f-ag\r")
        self.buffer("ssh-agent ")

    def test_preview_text(self):
        self.send("cat READ\t\t")
        self.expect("预览")
        self.expect("Hello")

    def test_native_ssh_selection_clears_underline_and_sets_teal(self):
        # Use a deterministic native host list without opening a connection.
        self.send(f"source {ROOT}/config/zsh/terminal-tools.zsh; "
                  "compdef '_hosts' ssh; zstyle ':completion:*' hosts localhost localtest; "
                  "PROMPT='hosts> '\r")
        self.expect("hosts> \x1b[K")
        self.send("ssh local\t\t")
        frame = self.expect("localhost")
        if b"\x1b[0;24;1;38;2;177;233;105;48;2;33;69;64m" not in frame:
            frame += self.expect("localhost")
        self.assertRegex(frame, rb"\x1b\[0;24;1;38;2;177;233;105;48;2;33;69;64mlocal(host|test)")
