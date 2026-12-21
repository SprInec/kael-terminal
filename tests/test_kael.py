import fcntl
import json
import os
from pathlib import Path
import pty
import select
import struct
import subprocess
import termios
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
KAEL = ROOT / "bin/kael"


class BrowserTest(unittest.TestCase):
    def test_catalog(self):
        entries = json.loads(subprocess.check_output([KAEL, "--json"]))
        names = {item["name"] for item in entries}
        self.assertEqual(len(names), len(entries))
        self.assertEqual(entries[0]["example"], "kael gitoui")
        self.assertTrue(all(all(item.values()) for item in entries))
        for line in (ROOT / "libexec/releases.tsv").read_text().splitlines():
            if line and not line.startswith("#"):
                self.assertIn(line.split()[0], names)
        for action in "start progress done fail warn clear watch run".split():
            self.assertIn("kael-tmux task " + action, names)
        for script in ("update", "uninstall", "bootstrap", "install"):
            self.assertIn("./" + script + ".sh", names)
        text = subprocess.check_output([KAEL, "进度", "--list"], text=True)
        self.assertIn("kael-tmux task progress 75", text)

    def test_search_and_print_only(self):
        for h, w in ((28, 108), (14, 44)):
            master, slave = pty.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", h, w, 0, 0))
            with subprocess.Popen([KAEL], stdin=slave, stdout=slave, stderr=slave,
                                  env=dict(os.environ, TERM="xterm-256color", LC_ALL="C.UTF-8")) as proc:
                try:
                    output = b""
                    deadline = time.monotonic() + 4
                    while b"kael" not in output and time.monotonic() < deadline:
                        if select.select([master], [], [], 0.1)[0]:
                            output += os.read(master, 65536)
                    self.assertIn(b"kael", output)
                    os.write(master, b"/uninstall\r\rp")
                    while proc.poll() is None and time.monotonic() < deadline:
                        if select.select([master], [], [], 0.1)[0]:
                            output += os.read(master, 65536)
                    self.assertEqual(proc.poll(), 0, output[-400:])
                    self.assertIn(b"./uninstall.sh --dry-run", output)
                finally:
                    if proc.poll() is None:
                        proc.kill()
                    os.close(slave)
                    os.close(master)

    def test_examples_topics_and_lookup(self):
        entries = json.loads(subprocess.check_output([KAEL, "--json"]))
        for entry in entries:
            self.assertGreaterEqual(len(entry["examples"]), 3, entry["name"])
            self.assertEqual(entry["examples"][0], entry["example"])
            self.assertTrue(all(item.strip() for item in entry["examples"]))
        git = next(e for e in entries if e["name"] == "git")
        self.assertIn("git log", git["topics"])
        self.assertIn("--pane", subprocess.check_output([KAEL, "--help-for", "kael-tmux task run"], text=True))
        self.assertIn("kael-tmux task", subprocess.check_output([KAEL, "--list", "--", "--pane"], text=True))
        self.assertNotEqual(subprocess.run([KAEL, "--help-for", "git log --all"],
                                           capture_output=True).returncode, 0)

    def test_native_help_is_sanitized_and_selects_only_fixed_arguments(self):
        import runpy
        from unittest.mock import patch
        module = runpy.run_path(str(KAEL))
        stdout = "\x1b[31mUsage\x1b[0m\n\x1bPqgraphics\x1b\\\n\x1b]0;title\x07--option"
        with patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, stdout, "")) as run:
            text = module["local_help"]("codex exec")
            self.assertEqual(text, "Usage\n\n--option")
            self.assertEqual(run.call_args.args[0], ("codex", "exec", "--help"))
            self.assertIs(run.call_args.kwargs["stdin"], subprocess.DEVNULL)
            self.assertEqual(module["local_help"]("codex exec"), text)
            run.assert_called_once()

    def test_rgb_help_search_and_example_selection(self):
        for disabled in (False, True):
            env = dict(os.environ, TERM="xterm-256color", LC_ALL="C.UTF-8", COLORTERM="truecolor")
            env.pop("NO_COLOR", None)
            if disabled:
                env["NO_COLOR"] = "1"
            master, slave = pty.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))
            with subprocess.Popen([KAEL, "python3"], stdin=slave, stdout=slave, stderr=slave, env=env) as proc:
                data = bytearray()

                def wait_for(needle):
                    limit = time.monotonic() + 6
                    while needle not in data and time.monotonic() < limit:
                        if select.select([master], [], [], 0.1)[0]:
                            data.extend(os.read(master, 65536))
                    self.assertIn(needle, data, data[-200:])

                try:
                    wait_for("用法".encode())
                    self.assertEqual(b"38;2;177;233;105" in data, not disabled)
                    self.assertEqual(b"48;2;56;70;39" in data, not disabled)
                    os.write(master, b"h")
                    wait_for("选主题".encode())
                    os.write(master, b"/PYTHONPATH\r")
                    wait_for(b"PYTHONPATH")
                    os.write(master, b"h]p")
                    wait_for(b"python3 script.py\r\n")
                    self.assertEqual(proc.wait(timeout=2), 0)
                finally:
                    if proc.poll() is None:
                        proc.kill()
                    os.close(slave)
                    os.close(master)
