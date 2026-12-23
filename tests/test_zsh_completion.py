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
        self.send("\x7f")
        self.buffer("ssh")
        self.send("\x7f")
        self.buffer("ss")

    def test_backspace_cancels_filter_and_help(self):
        for keys in ("-a\x7f", "-a\x08", "?\x7f"):
            self.send("\x15ssh\t\t")
            self.expect("命令")
            self.send(keys)
            self.buffer("ssh")

    def test_backspace_cancels_multiselect(self):
        self.send("cp pro\t\t")
        self.expect("预览")
        self.send("\0\x7f")
        self.buffer("cp pro")

    def test_scroll_preview(self):
        (self.home / "README.md").write_text("\n".join(chr(65 + i) * 5 for i in range(12)))
        self.send("cat READ\t\t")
        self.expect("DDDDD")
        self.send("\x1b[<65;70;10M" * 3)
        self.expect("LLLLL")
        self.send("\x1b[<64;70;10M" * 3)
        self.expect("AAAAA")
        self.send("\r")
        self.expect("\x1b[?1000l")
        self.buffer("cat README.md ")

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
        if b"\x1b[0;24;1;38;2;255;255;255;48;2;33;69;64m" not in frame:
            frame += self.expect("localhost")
        self.assertRegex(frame, rb"\x1b\[0;24;1;38;2;255;255;255;48;2;33;69;64mlocal(host|test)")

    def test_multiple_quoted_sources_and_marks(self):
        self.send("cp pro\t\t")
        self.expect("profile 中文")
        self.send("\0\0\r")
        self.buffer(r"cp profile\ 中文 projects ")

    def test_fuzzy_and_command_phrases(self):
        for raw, value in [("gco", "git checkout"), ("ssag", "ssh-agent")]:
            self.send("\x15" + raw + "\t")
            self.buffer(value + " ")
        (self.home / "navigation.cpp").touch()
        self.send("\x15cat navcpp\t")
        self.buffer("cat navigation.cpp ")

    def test_ssh_config_no_execution_or_system_accounts(self):
        ssh = self.home / ".ssh"
        ssh.mkdir()
        (ssh / "config").write_text("Include extra\nHost demo\n HostName 192.0.2.1\nMatch exec \"touch HAZARD\"\nHost *\n")
        (ssh / "extra").write_text("Host dev-board\n HostName 192.0.2.2\n")
        self.send("ssh user@de\t\t")
        data = self.expect("╯")
        self.assertIn(b"192.0.2.2", data)
        self.assertNotIn(b"daemon", data)
        self.send("\r")
        self.buffer("ssh user@dev-board ")
        self.assertFalse((self.home / "HAZARD").exists())

    def test_options_and_help(self):
        self.send("git log --\t\t")
        self.expect("单行显示提交")
        self.send("?")
        self.expect("帮助")
        self.send("?gra\r")
        self.buffer("git log --graph ")

    def test_menu_keys(self):
        self.send("cat READ\t\t")
        self.expect("预览")
        self.send("\x1f\x06")
        self.expect("前缀")
        self.send("\x1b[F\x1b[H\x19")
        self.expect("已复制")
        self.send("\x15README.t\r")
        self.buffer("cat README.txt ")

    def test_git_status_multi_and_stash(self):
        def git(*args):
            subprocess.run(["git", "-c", "user.name=test", "-c", "user.email=test@example.org", *args],
                           cwd=self.home, check=True, capture_output=True)
        git("init", "-b", "main")
        git("add", "README.md", "README.txt")
        git("commit", "-m", "test")
        (self.home / "README.md").write_text("edited")
        (self.home / "README.txt").unlink()
        self.send("git restore \t\t")
        data = self.expect("╯")
        self.assertIn("已删除".encode(), data)
        self.send("\0\0\r")
        self.buffer("git restore README.md README.txt ")
        git("stash", "push", "-m", "changes")
        self.send("\x15git stash apply sta\t")
        self.buffer(r"git stash apply stash@\{0\} ")

    def test_devices_and_remote_preview(self):
        (self.home / "adb").write_text("""#!/bin/sh
case "$*" in
    "devices -l") printf 'List of devices attached\\nremote:5555 offline\\ndemo device model:Test usb:1\\n' ;;
    *"ls -ld "*) printf '%s\\n' '-rw-r--r-- 1 root root 4096 Feb 1 notes.txt' '2026-12-23 10:51:34.123 +0800' '2025-01-02 03:04:05.000 +0800' ;;
    *"/system/bin"*) printf 'logcat\\ngetprop\\n' ;;
    *) printf 'backup/\\nnotes.txt\\n' ;;
esac
""")
        self.send("adb -s \t\t")
        data = self.expect("╯")
        self.assertIn("离线".encode(), data)
        self.assertIn(b"USB", data)
        self.send("\x07\x15adb shell getp\t")
        self.buffer("adb shell getprop ")
        self.send("\x15adb pull /data/\t\t")
        self.expect("设备信息")
        self.send("\x1b[B")
        data = re.sub(rb"\x1b\[[0-9;]*m", b"", self.expect("2026-12-23 10:51:34"))
        self.assertIn(b"4 kb", data)
        self.assertIn(b"2025-01-02 03:04:05", data)
        self.send("\x12")
        self.expect("已刷新")
        self.send("\r")
        self.buffer("adb pull /data/backup/")

    def test_ouch_subcommand_layout(self):
        self.send("ouch \t\t")
        frame = self.expect("╯")
        plain = re.sub(rb"\x1b\[[0-9;]*m", b"", frame).decode()
        for label in ("子命令", "1/8", "compress", "decompress", "list", "help", "查看压缩包内容"):
            self.assertIn(label, plain)
        self.assertEqual(plain.count("│"), 16)
        self.send("ls\r")
        self.buffer("ouch ls ")
        self.send("\x15ouch help \t\t")
        self.expect("1/4")
        self.send("dec\r")
        self.buffer("ouch help decompress ")

    def test_simple_native_candidates_use_shared_frame(self):
        self.send("function _sample() { compadd -- north south west }; compdef _sample sample\r")
        self.expect("ready> \x1b[K")
        self.send("sample \t\t")
        self.expect("补全")
        self.send("we\r")
        self.buffer("sample west ")
        self.send("\x15print +$+functions[compadd]\r")
        self.expect("+0")

    def test_adb_recent_directory(self):
        self.send("adb push file /data/al\t")
        time.sleep(.25)
        self.buffer("adb push file /data/alpha/")
        self.send("\x15adb push file \t\t")
        self.expect("最近目标")
        self.send("\r")
        self.buffer("adb push file /data/alpha/")

    def test_history_bumps_frequent_host_but_exact_match_wins(self):
        ssh = self.home / ".ssh"
        ssh.mkdir()
        (ssh / "config").write_text("Host studio\nHost studio-west\nHost studio-east\n")
        self.send("ssh studio-\t\t")
        self.expect("主机")
        self.send("east\r")
        self.buffer("ssh studio-east ")
        self.send("\x15ssh studio-\t\t")
        self.expect("主机")
        self.send("\r")
        self.buffer("ssh studio-east ")
        self.send("\x15ssh studio\t\t")
        self.expect("主机")
        self.send("\r")
        self.buffer("ssh studio ")

    def test_disconnect_stops_remote_wait(self):
        (self.home / "adb").write_text("""#!/bin/sh
case "$*" in
  wait-for-disconnect) exit 0 ;;
  *) exec sleep 5 ;;
esac
""")
        self.send("adb pull /slow/\t\t")
        self.expect("查询失败或超时", timeout=1)

    def test_git_tags_paths_and_upstream(self):
        def git(*args):
            subprocess.run(["git", "-c", "user.name=test", "-c", "user.email=test@example.org", *args],
                           cwd=self.home, check=True, capture_output=True)
        git("init", "-b", "main")
        git("add", "README.md")
        git("commit", "-m", "track")
        git("tag", "release-1")
        git("branch", "base")
        git("branch", "--set-upstream-to=base")
        git("commit", "--allow-empty", "-m", "ahead")
        self.send("git checkout \t\t")
        frame = self.expect("╯")
        self.assertIn("↑1".encode(), frame)
        self.assertIn(b"release-1", frame)
        self.assertIn(b"README.md", frame)
        self.send("\x07\x15git checkout -- READ\t")
        self.expect("README.md")
        self.buffer("git checkout -- README.md ")

    def test_yazi_icons_keep_their_own_color_and_spacing(self):
        shutil.copytree(ROOT / "config/yazi/flavors", self.home / ".config/yazi/flavors")
        for name in ("demo.cpp", "demo.py", "demo.test.ts"):
            (self.home / name).touch()
        self.send("cat demo\t\t")
        frame = self.expect("╯")
        # The selected C++ icon is still blue. Only the filename gets the teal fill.
        self.assertIn("\x1b[38;2;81;154;186m󲘝".encode(), frame)
        self.assertIn("\x1b[38;2;255;188;3m".encode(), frame)
        plain = re.sub(rb"\x1b\[[0-9;?]*[a-zA-Z]", b"", frame).decode()
        for label in ("󲘝  demo.cpp", "  demo.py", "󳒙  demo.test.ts"):
            self.assertIn(label, plain)
        self.send("\r")
        self.buffer("cat demo.cpp ")

    def test_yazi_preview_shares_the_list_glyphs(self):
        shutil.copytree(ROOT / "config/yazi/flavors", self.home / ".config/yazi/flavors")
        (self.home / "profile 中文/main.py").touch()
        self.send("cd pro\t\t")
        self.assertIn("󲗿".encode(), self.expect("╯"))
        preview = self.expect("")
        self.assertIn(b"\x1b[38;2;255;188;3m", preview)

    def test_native_directory_selection_redraw_offsets(self):
        for name in "123":
            (self.home / "logs/1222" / name).mkdir(parents=True)
        self.send(f"source {ROOT}/config/zsh/terminal-tools.zsh; "
                  "bindkey '^I' kael-tab; PROMPT='grid> '\r")
        self.expect("grid> \x1b[K")
        self.send("xdg-open ~/logs/1222/\t\t")
        self.expect("~/logs/1222/1/")
        # Each column has an icon, two spaces, a digit, a slash and a two-cell gap.
        for digit, offset in (("2", 7), ("3", 14)):
            self.send("\t")
            frame = self.expect(f"~/logs/1222/{digit}/")
            plain = re.sub(rb"\x1b\[[0-9;]*m", b"", frame).decode()
            self.assertIn(f"\x1b[{offset}C  {digit}/", plain)
        self.send("\r")
        self.buffer("xdg-open ~/logs/1222/3/")

    def test_native_file_grid_has_display_only_icons(self):
        shutil.copytree(ROOT / "config/yazi/flavors", self.home / ".config/yazi/flavors")
        (self.home / "test folder").mkdir()
        (self.home / "test.txt").touch()
        self.send("zstyle ':completion:*' menu select\r")
        self.expect("ready> \x1b[K")
        self.send("echo test\t\t")
        frame = self.expect("test.txt")
        plain = re.sub(rb"\x1b\[[0-9;?]*[a-zA-Z]", b"", frame).decode()
        self.assertIn("󲗿  test folder", plain)
        self.assertIn("  test.txt", plain)
        self.send("\r")
        self.buffer(r"echo test\ folder/")

    @unittest.skipUnless(shutil.which("eza"), "needs eza")
    def test_eza_icons_only_on_terminal(self):
        (self.home / "eza").symlink_to(shutil.which("eza"))
        self.send(f"rehash; source {ROOT}/config/zsh/terminal-tools.zsh; PROMPT='listed> '\r")
        self.expect("listed> \x1b[K")
        for cmd in ("ls", "eza", "ll", "la", "l", "lt", "lgit"):
            self.send(cmd + " .\r")
            frame = self.expect("listed> \x1b[K")
            plain = re.sub(rb"\x1b\[[0-9;]*m", b"", frame).decode()
            self.assertRegex(plain, r"[\ue000-\uf8ff\U000f0000-\U000ffffd]  projects", cmd)
        self.send("ls -1 . > listing\r")
        self.expect("listed> \x1b[K")
        self.assertIn("projects", (self.home / "listing").read_text().splitlines())
