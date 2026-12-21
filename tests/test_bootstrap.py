"""Offline bootstrap tests with real configuration deployment in a temporary HOME."""

import hashlib
from pathlib import Path
import re
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


def script(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/bash\nset -eu\n" + body + "\n")
    path.chmod(0o755)


class BootstrapTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = home = Path(tmp.name) / "test home"
        self.bin = commands = home / "bin"
        self.env = {"HOME": str(home), "PATH": f"{commands}:/usr/bin:/bin"}
        script(commands / "sudo", 'exec "$@"')
        script(commands / "apt-get", 'echo "$1" >> "$HOME/events"')
        for name in ("zsh", "pkg-config", "rustc", "cargo"):
            script(commands / name, "exit 0")
        script(commands / "npm", """
if [[ $1 == ci ]]; then
    cd "$3"
    python3 -c 'import json; print(*json.load(open("package.json"))["dependencies"], sep="\\n")' |
    while read -r name; do
        mkdir -p "node_modules/$name"
        touch "node_modules/$name/package.json"
    done
fi""")
        script(commands / "curl", """
while [[ $1 != --output ]]; do shift; done
cp "$HOME/installer" "$2"
""")
        installer = home / "installer"
        script(installer, """
[[ " $* " == *" -y "* && " $* " == *" --no-modify-path "* ]]
echo installed >> "$HOME/events"
dest="$RUSTUP_HOME/toolchains/${!#}-$(uname -m)-unknown-linux-gnu/bin"
mkdir -p "$dest"
for tool in cargo rustc; do
    printf '#!/bin/sh\\necho %s %s\\n' "$tool" "${!#}" > "$dest/$tool"
    chmod +x "$dest/$tool"
done""")
        digest = hashlib.sha256(installer.read_bytes()).hexdigest()
        bootstrap = (ROOT / "bootstrap.sh").read_text()
        (home / "bootstrap.sh").write_text(re.sub(r"checksum=[a-f0-9]{64}", f"checksum={digest}", bootstrap))
        (home / "libexec").mkdir()
        (home / "libexec/releases.tsv").touch()
        for name in ("install.sh", "libexec/deploy.py", "config"):
            (home / name).symlink_to(ROOT / name)
        script(home / "vendor/tmux/build.sh", "exit 0")
        for name in ("gitoui", "sshub"):
            script(home / f"vendor/{name}/build.sh", 'cargo --version; rustc --version')

    def bootstrap(self, *args, success=True):
        result = subprocess.run(["bash", "bootstrap.sh", *args], cwd=self.home,
                                env=self.env, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def test_desktop_install_and_repeat(self):
        self.assertIn("Rust/Cargo", self.bootstrap("--dry-run"))
        self.assertFalse((self.home / ".local").exists())
        self.assertFalse((self.home / "events").exists())
        self.assertIn("cargo 1.97.1", self.bootstrap())
        self.assertTrue((self.home / ".config/tabby/config.yaml").exists())
        self.assertIn("配置已是当前版本", self.bootstrap())
        self.assertEqual((self.home / "events").read_text().splitlines(),
                         ["update", "install", "installed", "update", "install"])

    def test_old_toolchain_is_preserved(self):
        for tool in ("rustc", "cargo"):
            script(self.bin / tool, f"echo {tool} 1.89.0")
        output = self.bootstrap("--headless", "--skip-apt")
        self.assertIn("rustc 1.97.1", output)
        self.assertIn("1.89.0", (self.bin / "rustc").read_text())
        self.assertEqual((self.home / "events").read_text(), "installed\n")
        self.assertFalse((self.home / ".config/tabby").exists())

    def test_old_cargo_and_hidden_toolchain(self):
        script(self.bin / "rustc", "echo rustc 1.97.1")
        script(self.bin / "cargo", "echo cargo 1.9.0")
        cargo = self.home / "custom cargo"
        self.env["CARGO_HOME"] = str(cargo)
        for tool in ("rustc", "cargo"):
            script(cargo / "bin" / tool, f"echo {tool} 1.90.0")
        output = self.bootstrap("--skip-apt", "--headless")
        self.assertIn("cargo 1.90.0", output)
        self.assertFalse((self.home / "events").exists())

    def test_bad_download_stops_before_deployment(self):
        (self.home / "installer").write_text("exit 0")
        output = self.bootstrap("--skip-apt", "--headless", success=False)
        self.assertIn("SHA-256", output)
        self.assertFalse((self.home / ".zshrc").exists())
