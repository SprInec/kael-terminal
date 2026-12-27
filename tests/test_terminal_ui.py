"""Public launcher checks in pipes and real pseudo-terminals."""
import fcntl
import os
from pathlib import Path
import pty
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


class TerminalTest(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.home = Path(home.name)
        self.env = {"HOME": home.name, "PATH": "/usr/bin:/bin",
                    "LANG": "C.UTF-8", "TERM": "xterm-256color"}

    def command(self, *args):
        return subprocess.check_output(args, cwd=ROOT, env=self.env, timeout=15, text=True)

    def test_pipe_is_plain_and_read_only(self):
        for command in ("./bootstrap.sh", "./install.sh", "./uninstall.sh"):
            out = self.command(command, "--tui")
            self.assertEqual(out.count("KAEL TERMINAL"), 1)
            self.assertIn("[PREVIEW]", out)
            self.assertNotIn("\x1b", out)
        self.assertFalse(list(self.home.iterdir()))
        self.command("./install.sh", "--headless")
        config = self.home / ".zshrc"
        before = config.read_bytes()
        for args in (("./update.sh", "--local"), ("./install.sh", "rollback"), ("./uninstall.sh",)):
            out = self.command(*args, "--tui")
            self.assertIn("[PREVIEW]", out)
            self.assertEqual(out.count("KAEL TERMINAL"), 1)
            self.assertEqual(config.read_bytes(), before)

    def launch(self, width, *args, cwd=ROOT):
        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        self.resize(master, width)
        process = subprocess.Popen(args, cwd=cwd, env=self.env, stdin=slave, stdout=slave, stderr=slave)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        return master, process

    @staticmethod
    def resize(fd, width):
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 18, width, 0, 0))

    def until(self, fd, message):
        data = b""
        end = time.monotonic() + 6
        while message.encode() not in data and time.monotonic() < end:
            if select.select([fd], [], [], 0.2)[0]:
                data += os.read(fd, 65536)
        self.assertIn(message.encode(), data)
        return data

    def test_wide_narrow_and_detail(self):
        fd, process = self.launch(100, "./bootstrap.sh", "--tui")
        self.until(fd, "PAGE")
        os.write(fd, b"\t\t")
        self.until(fd, "starship")
        os.write(fd, b"\r")
        self.until(fd, "https://")
        self.resize(fd, 40)
        os.write(fd, b"\rj")
        self.until(fd, "q ")
        os.write(fd, b"q")
        self.assertEqual(process.wait(timeout=5), 0)
        self.assertFalse(list(self.home.iterdir()))

    def test_small_screen_keeps_tool_names_and_versions(self):
        fd, process = self.launch(40, "./bootstrap.sh", "--tui")
        self.until(fd, "ca-certificates")
        os.write(fd, b"\t\t")
        view = self.until(fd, "yazi")
        self.assertIn(b"starship", view)
        self.assertIn(b"v1.", view)
        os.write(fd, b"q")
        self.assertEqual(process.wait(timeout=5), 0)

    def test_plain_fallback(self):
        for width, overrides in [(30, {"NO_COLOR": "1"}), (80, {"TERM": "dumb"}),
                                 (80, {"CI": "1"}), (80, {"KAEL_UI": "plain"})]:
            with self.subTest(width=width, overrides=overrides):
                self.env = {**self.env, **overrides}
                fd, process = self.launch(width, "./install.sh", "--only", "completion", "--tui")
                self.assertNotIn(b"\x1b", self.until(fd, "[END]"))
                self.assertEqual(process.wait(timeout=5), 0)
                for name in overrides:
                    self.env.pop(name)
                self.env["TERM"] = "xterm-256color"

    def test_navigation_search_and_cleanup(self):
        self.env.update(TMUX="test", TMUX_PANE="%1")
        fd, process = self.launch(96, "./bootstrap.sh", "--tui")
        nav = "\x1b]777;kael-nav;"
        self.until(fd, nav + "menu;1/")
        os.write(fd, b"j")
        self.until(fd, nav + "menu;2/")
        os.write(fd, b"/starship-xyz")
        self.until(fd, nav + "menu;0/0\x07")
        os.write(fd, b"\x7f\x7f\x7f\x7f\r")
        self.until(fd, nav + "menu;1/")
        os.write(fd, b"q")
        self.until(fd, nav + "clear\x07")
        self.assertEqual(process.wait(timeout=5), 0)
        self.assertFalse(list(self.home.iterdir()))

    def test_changes_report_progress_and_clear_on_failure(self):
        self.env.update(TMUX="test", TMUX_PANE="%1", NO_COLOR="1")
        for command, success in [(("./install.sh", "rollback"), False),
                                 (("./install.sh", "--only", "completion"), True),
                                 (("./uninstall.sh",), True)]:
            fd, process = self.launch(88, *command, "--no-tui")
            output = self.until(fd, "\x1b]9;4;0;0\x07")
            self.assertEqual(process.wait(timeout=5) == 0, success)
            values = [int(item.split(b"\x07", 1)[0]) for item in output.split(b"\x1b]9;4;1;")[1:]]
            self.assertEqual(values, sorted(set(values)))
            self.assertEqual(values[0], 0)
            self.assertEqual(values[-1] == 100, success)
            if success:
                self.assertGreater(len(values), 2)

    def test_progress_opt_out_and_shell_api(self):
        self.env.update(TMUX="test", TMUX_PANE="%1", KAEL_PROGRESS="off")
        command = ("sh", "-c", ". ./libexec/terminal.sh; ui_progress 42; ui_progress clear; echo finished")
        fd, process = self.launch(80, *command)
        self.assertNotIn(b"\x1b]", self.until(fd, "finished"))
        self.assertEqual(process.wait(timeout=5), 0)
        self.env.pop("KAEL_PROGRESS")
        self.assertEqual(self.command(*command), "finished\n")
        fd, process = self.launch(80, *command)
        self.assertIn(b"\x1b]9;4;1;42\x07\x1b]9;4;0;0\x07", self.until(fd, "finished"))
        self.assertEqual(process.wait(timeout=5), 0)

    def test_interrupt_clears_navigation(self):
        self.env.update(TMUX="test", TMUX_PANE="%1")
        fd, process = self.launch(90, "./install.sh", "--tui")
        self.until(fd, "\x1b]777;kael-nav;menu;1/")
        process.send_signal(signal.SIGINT)
        self.until(fd, "\x1b]777;kael-nav;clear\x07")
        self.assertEqual(process.wait(timeout=5), 130)
        self.assertFalse(list(self.home.iterdir()))

    def test_default_confirmation_and_cancellation(self):
        for command in (("./bootstrap.sh", "--headless"), ("./install.sh", "--headless")):
            fd, process = self.launch(88, *command)
            self.until(fd, "待确认")
            os.write(fd, b"x")
            self.until(fd, "确认执行")
            os.write(fd, b"nq")
            self.assertEqual(process.wait(timeout=5), 0)
            self.assertFalse(list(self.home.iterdir()))
        fd, process = self.launch(40, "./install.sh", "--headless")
        self.until(fd, "待确认")
        os.write(fd, b"xy")
        self.until(fd, "部署配置完成")
        self.assertEqual(process.wait(timeout=5), 0)
        config = self.home / ".zshrc"
        self.assertTrue(config.exists())
        config.write_text(config.read_text() + "# local\n")
        for cmd in (("./update.sh", "--local"), ("./uninstall.sh",)):
            fd, process = self.launch(88, *cmd)
            self.until(fd, "待确认")
            os.write(fd, b"q")
            self.assertEqual(process.wait(timeout=5), 0)
            self.assertTrue(config.exists())
        fd, process = self.launch(88, "./uninstall.sh")
        self.until(fd, "待确认")
        os.write(fd, b"xy")
        self.until(fd, "卸载完成")
        self.assertEqual(process.wait(timeout=5), 0)
        self.assertIn("# local", config.read_text())

    def test_bootstrap_live_output_prompt_resize_and_failure(self):
        commands = self.home / "bin"
        commands.mkdir()
        self.env.update(PATH=f"{commands}:/usr/bin:/bin", NO_COLOR="1",
                        TMUX="test", TMUX_PANE="%1")
        for name, body in {
            "sudo": 'exec "$@"',
            "apt-get": r"""
                for i in $(seq 1 2000); do echo "package-$i 安装依赖"; done
                printf '\033[31mread-input\033[0m ' >&2
                read -r answer
                echo "got-$answer" >&2
                exit 37
            """,
        }.items():
            path = commands / name
            path.write_text("#!/bin/sh\n" + body + "\n")
            path.chmod(0o755)
        fd, process = self.launch(96, "./bootstrap.sh", "--headless")
        before = self.until(fd, "待确认")
        self.assertNotIn(b"libdbus-1-dev", before)
        os.write(fd, b"xy")
        data = self.until(fd, "read-input")
        self.assertIn("实时日志".encode(), data)
        self.assertNotIn(b"package-100 ", data)
        self.resize(fd, 38)
        self.until(fd, "package-2000")
        os.write(fd, b"ok\n")
        end = self.until(fd, "[LOG]")
        self.assertIn(b"\x1b[?1049l", end)
        self.assertIn(b"\x1b]9;4;0;0\x07", end)
        self.assertIn(b"got-ok", end)
        self.assertIn("退出码 37".encode(), end)
        self.assertEqual(process.wait(timeout=5), 37)
        log, = (self.home / ".local/state/kael-terminal/logs").glob("*.log")
        self.assertEqual(log.stat().st_mode & 0o777, 0o600)
        content = log.read_text()
        self.assertIn("package-1 ", content)
        self.assertIn("package-2000 ", content)
        self.assertNotIn("\x1b", content)
        self.assertFalse((self.home / ".zshrc").exists())

    def test_live_deployment_log_and_direct_opt_out(self):
        fd, process = self.launch(42, "./install.sh", "--headless")
        self.until(fd, "待确认")
        os.write(fd, b"xy")
        output = self.until(fd, "[LOG]")
        self.assertIn("实时日志".encode(), output)
        self.assertIn(b"100%", output)
        self.assertEqual(process.wait(timeout=5), 0)
        logs = self.home / ".local/state/kael-terminal/logs"
        log, = logs.glob("*.log")
        self.assertIn("写入", log.read_text())
        self.assertIn(".zshrc", log.read_text())
        fd, process = self.launch(80, "./uninstall.sh", "--no-tui")
        self.assertNotIn(b"\x1b[?1049h", self.until(fd, "卸载完成"))
        self.assertEqual(process.wait(timeout=5), 0)
        self.assertEqual(list(logs.glob("*.log")), [log])

    def test_interrupt_restores_live_terminal(self):
        self.env.update(TMUX="test", TMUX_PANE="%1")
        fd, process = self.launch(80, "python3", "-B", "libexec/terminal_ui.py", "INSTALL",
                                  "python3", "-c", "import time; print('\\03623'); time.sleep(15)")
        self.until(fd, "\x1b]9;4;1;23\x07")
        process.send_signal(signal.SIGINT)
        output = self.until(fd, "[LOG]")
        self.assertIn(b"\x1b[?1049l", output)
        self.assertIn(b"\x1b]9;4;0;0\x07", output)
        self.assertNotIn(b"100%", output)
        self.assertEqual(process.wait(timeout=5), 130)

    def test_explicit_preview_never_applies(self):
        fd, process = self.launch(80, "./install.sh", "--tui")
        self.until(fd, "只读")
        os.write(fd, b"xyq")
        self.assertEqual(process.wait(timeout=5), 0)
        self.assertFalse(list(self.home.iterdir()))

    def test_noop_update_can_still_review_live_status_repair(self):
        self.command("./install.sh", "--headless")
        fd, process = self.launch(96, "./update.sh", "--local")
        self.until(fd, "待确认")
        os.write(fd, b"xy")
        self.until(fd, "增量更新完成")
        self.assertEqual(process.wait(timeout=5), 0)

    def test_remote_update_reviews_before_merge(self):
        base = self.home
        origin, checkout = base / "source", base / "checkout"
        origin.mkdir()
        for name in ("config", "libexec", "bin", "vendor/tmux-sessionx"):
            shutil.copytree(ROOT / name, origin / name, ignore=shutil.ignore_patterns("__pycache__"))
        for name in ("install.sh", "update.sh"):
            shutil.copy2(ROOT / name, origin / name)

        def git(*args, cwd=origin):
            return subprocess.check_output(
                ["git", "-c", "user.name=test", "-c", "user.email=test@example.org", *args],
                cwd=cwd, env=self.env, stderr=subprocess.PIPE, timeout=15)

        git("init", "-b", "main")
        git("add", ".")
        git("commit", "-m", "initial")
        git("clone", str(origin), str(checkout))
        self.command(str(checkout / "install.sh"), "--headless")
        old = git("rev-parse", "HEAD")
        with (origin / "config/gitoui/config.toml").open("a") as file:
            file.write("# revised\n")
        git("commit", "-am", "update")
        for keys, expected in ((b"q", old), (b"xy", git("rev-parse", "HEAD"))):
            fd, process = self.launch(96, "./update.sh", cwd=checkout)
            self.until(fd, "config/gitoui/config.toml")
            os.write(fd, keys)
            if keys == b"xy":
                self.until(fd, "增量更新完成")
            self.assertEqual(process.wait(timeout=6), 0)
            self.assertEqual(git("rev-parse", "HEAD", cwd=checkout), expected)
            self.assertEqual("# revised" in (self.home / ".config/gitoui/config.toml").read_text(),
                             keys == b"xy")
        log, = (self.home / ".local/state/kael-terminal/logs").glob("*.log")
        self.assertIn("[GIT]", log.read_text())
        self.assertIn("增量更新完成", log.read_text())
