"""Offline bootstrap tests with real configuration deployment in a temporary HOME."""

import hashlib
import json
from pathlib import Path
import platform
import re
import shutil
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
        script(commands / "apt-get", """
echo "$1" >> "$HOME/events"
echo "$*" >> "$HOME/apt-args"
if [[ $1 == update ]]; then
    if [[ ${UPDATE_STATUS:-0} == 100 ]]; then
        echo 'NO_PUBKEY EB3E94ADBE1229CF' >&2
        echo 'NO_PUBKEY 65ADECD7A7039392' >&2
    fi
    exit "${UPDATE_STATUS:-0}"
fi
exit "${INSTALL_STATUS:-0}"
""")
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
else
    exit 1
fi""")
        script(commands / "curl", """
while [[ $1 != --output ]]; do shift; done
if [[ $3 == https://chatgpt.com/codex/install.sh ]]; then
    cp "$HOME/codex-install.sh" "$2"
else
    cp "$HOME/installer" "$2"
fi
""")
        script(home / "codex-install.sh", r"""
[ "$CODEX_RELEASE" = latest ] && [ "$CODEX_NON_INTERACTIVE" = 1 ] || exit 1
echo "$CODEX_RELEASE" >> "$HOME/codex-events"
[ -z "${BROKEN_INSTALL:-}" ] || exit 0
dest="${CODEX_HOME:-$HOME/.codex}/packages/standalone/current/bin"
mkdir -p "$dest" "$CODEX_INSTALL_DIR"
printf '#!/bin/sh\necho codex-cli %s\n' "${LATEST:-1.2.3}" > "$dest/codex"
chmod +x "$dest/codex"
ln -sf "$dest/codex" "$CODEX_INSTALL_DIR/codex"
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
        for name in ("install.sh", "libexec/deploy.py", "libexec/terminal.sh", "libexec/terminal_ui.py", "config"):
            (home / name).symlink_to(ROOT / name)
        script(home / "vendor/tmux/build.sh", "exit 0")
        for name in ("gitoui", "sshub"):
            script(home / f"vendor/{name}/build.sh", 'cargo --version; rustc --version')

    def bootstrap(self, *args, success=True, expected_code=None):
        result = subprocess.run(["bash", "bootstrap.sh", *args], cwd=self.home,
                                env=self.env, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        if expected_code is not None:
            self.assertEqual(result.returncode, expected_code, result.stderr)
        return result.stdout + result.stderr

    def test_unrelated_repo_errors_allow_dependency_and_tabby_install(self):
        self.env["UPDATE_STATUS"] = "100"
        digest = hashlib.sha256((self.home / "installer").read_bytes()).hexdigest()
        script(self.bin / "dpkg-query", "exit 1")
        (self.home / "libexec/releases.tsv").write_text(
            f"tabby {platform.machine()} {digest} https://example.org/tabby.deb\n")
        output = self.bootstrap()
        self.assertIn("NO_PUBKEY EB3E94ADBE1229CF", output)
        self.assertIn("NO_PUBKEY 65ADECD7A7039392", output)
        self.assertIn("索引可能已过期", output)
        update, packages, tabby = (self.home / "apt-args").read_text().splitlines()
        self.assertEqual(update, "update -o Acquire::Retries=3")
        for command in (packages, tabby):
            self.assertTrue(command.startswith("install -y --no-remove -o Acquire::Retries=3 "
                                               "-o DPkg::Lock::Timeout=60 "))
            self.assertNotIn("--allow", command)
        self.assertIn("libdbus-1-dev", packages)
        self.assertTrue(tabby.endswith("/tabby.deb"))
        self.assertTrue((self.home / ".zshrc").exists())

    def test_install_failure_after_failed_refresh_stops_deployment(self):
        self.env.update(UPDATE_STATUS="100", INSTALL_STATUS="100")
        output = self.bootstrap("--headless", success=False, expected_code=100)
        self.assertIn("安装系统依赖", output)
        self.assertIn("--dry-run", output)
        self.assertEqual((self.home / "events").read_text(), "update\ninstall\n")
        self.assertFalse((self.home / ".zshrc").exists())

    def test_update_interruption_or_permission_failure_is_fatal(self):
        for code in (1, 130):
            with self.subTest(code=code):
                self.env["UPDATE_STATUS"] = str(code)
                self.bootstrap("--headless", success=False, expected_code=code)
        self.assertEqual((self.home / "events").read_text(), "update\nupdate\n")

    def test_codex_latest_and_zsh_priority(self):
        log = self.home / "codex-events"
        self.assertIn("~/.local/bin/codex", self.bootstrap("--headless", "--dry-run"))
        self.assertFalse(log.exists())
        data = self.home / "custom data"
        self.env.update(XDG_DATA_HOME=str(data), CODEX_HOME=str(self.home / "custom codex"))
        private = data / "kael-terminal"
        old = private / "lib/node_modules/@openai/codex/bin/codex.js"
        script(old, "echo old")
        launcher = private / "bin/codex"
        launcher.parent.mkdir()
        launcher.symlink_to(old)
        wrapper = self.home / ".local/share/codex-tabby/shell.sh"
        script(wrapper, "codex() { echo preview; }")
        (self.home / ".zshrc").write_text('source "$HOME/.local/share/codex-tabby/shell.sh"\n')
        self.bootstrap("--headless")
        self.assertFalse(launcher.is_symlink())
        self.env["LATEST"] = "1.2.4"
        self.bootstrap("--headless", "--incremental")
        self.assertEqual(log.read_text().splitlines(), ["latest", "latest"])

        script(self.bin / "fzf", "exit 0")
        script(self.home / ".cargo/bin/codex", "echo cargo")
        (self.home / ".cargo/env").write_text('export PATH="$HOME/.cargo/bin:$PATH"\n')
        output = subprocess.check_output(
            ["/usr/bin/zsh", "-ic", "command -v codex && codex --version"],
            env=dict(self.env, TERM="dumb"), text=True, timeout=10)
        entry = self.home / ".local/bin/codex"
        self.assertEqual(output.splitlines(), [str(entry), "codex-cli 1.2.4"])
        subprocess.check_output([ROOT / "uninstall.sh", "--no-tui"], env=self.env)
        self.assertTrue(entry.is_file())

    def test_codex_broken_install_stops_deployment(self):
        self.env["BROKEN_INSTALL"] = "1"
        self.assertIn("安装校验失败", self.bootstrap("--headless", success=False))
        self.assertFalse((self.home / ".zshrc").exists())

    def test_desktop_install_and_repeat(self):
        self.assertIn("Rust/Cargo", self.bootstrap("--dry-run"))
        self.assertFalse((self.home / ".local").exists())
        self.assertFalse((self.home / "events").exists())
        self.assertIn("cargo 1.97.1", self.bootstrap())
        config = self.home / ".config"
        tabby = (config / "tabby/config.yaml").read_text()
        self.assertIn("font: Kael Starship Prompt Icons,Liberation Mono\n", tabby)
        self.assertIn("name: Tabby Default\n", tabby)
        self.assertIn("colorSchemeMode: dark", tabby)
        plugin = config / "tabby/plugins/node_modules/tabby-tmux-capsule-alignment"
        for script_name in ("gitoui-icons.js", "codex-input.js", "codex-meters.js", "file-drop.js"):
            self.assertTrue((plugin / script_name).is_file())
        gitoui = (config / "gitoui/config.toml").read_text()
        self.assertIn('theme = "kael-tmux"', gitoui)
        self.assertIn('graph_enabled = true', gitoui)
        self.assertTrue((config / "gitoui/themes/kael-tmux.toml").is_file())
        codex = (self.home / ".codex/config.toml").read_text()
        self.assertIn("sidebar_width_percent = 49", codex)
        provider = self.home / ".codex/statusline/ada-usage-statusline/statusline.py"
        self.assertTrue(provider.is_file())
        self.assertIn(str(provider), codex)
        self.assertTrue((self.home / ".local/share/kael-terminal/bin/codex-sixel").is_file())
        self.assertTrue((config / "tmux/codex_resume.py").is_file())
        self.assertTrue((config / "tabby/plugins/local/tabby-tmux-capsule-alignment/image-original.py").is_file())
        self.assertFalse((self.home / ".local/share/kael-terminal/codex-tabby-preview.py").exists())
        self.assertNotIn("function codex()", (config / "kael-terminal/terminal-tools.zsh").read_text())
        self.assertTrue((self.home / ".local/share/kael-terminal/bin/kael").is_file())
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

    def test_incremental_builds_only_changed_component(self):
        for name in ("tmux", "gitoui", "sshub"):
            script(self.home / f"vendor/{name}/build.sh", f"""
echo {name} >> "$HOME/builds"
touch "$1"
chmod +x "$1"
""")
        self.bootstrap("--headless")
        log = self.home / "builds"
        self.assertEqual(log.read_text().splitlines(), ["tmux", "gitoui", "sshub"])
        log.write_text("")
        self.bootstrap("--headless", "--incremental")
        self.assertEqual(log.read_text(), "")
        (self.home / "vendor/gitoui/render.patch").touch()
        self.assertIn("需要构建 gitoui", self.bootstrap("--headless", "--incremental", "--dry-run"))
        self.assertEqual(log.read_text(), "")
        self.bootstrap("--headless", "--incremental")
        self.assertEqual(log.read_text(), "gitoui\n")
        self.assertEqual((self.home / "events").read_text().splitlines(),
                         ["update", "install", "installed"])

    @unittest.skipUnless(shutil.which("npm"), "requires npm")
    def test_tabby_uninstall_does_not_fetch_host_dependencies(self):
        self.bootstrap()
        plugins = self.home / ".config/tabby/plugins"
        lock = plugins / "package-lock.json"
        before = json.loads(lock.read_text())["packages"]
        # Tabby uses Arborist without bootstrap's --legacy-peer-deps. Removing
        # SFTP+ must not pull in the host APIs used by cursor-trail.
        subprocess.run(["npm", "uninstall", "--package-lock-only", "--offline",
                        "--cache", self.home / "empty-cache", "--ignore-scripts",
                        "--no-audit", "--no-fund", "tabby-sftp-plus"],
                       cwd=plugins, check=True, stdout=subprocess.PIPE)
        after = json.loads(lock.read_text())["packages"]
        self.assertIn("node_modules/tabby-sftp-plus", before)
        self.assertEqual(set(after), set(before) - {"node_modules/tabby-sftp-plus"})

    def test_uninstall_keeps_plugin_replaced_by_directory(self):
        self.bootstrap()
        modules = self.home / ".config/tabby/plugins/node_modules"
        plugin = modules / "tabby-background"
        other = modules / "tabby-highlight"
        self.assertTrue(plugin.is_symlink())
        plugin.unlink()
        plugin.mkdir()
        local = plugin / "package.json"
        local.write_text('{"version":"local"}')

        for option in ("--dry-run", "--no-tui"):
            output = subprocess.check_output([ROOT / "uninstall.sh", option],
                                             env=self.env, text=True)
            self.assertIn(f"保留本地修改 {plugin}", output)
            self.assertEqual(local.read_text(), '{"version":"local"}')
            self.assertEqual(other.is_symlink(), option == "--dry-run")

    def test_uninstall_restores_initial_config_and_preserves_local_edits(self):
        original = self.home / ".config/gitoui/config.toml"
        original.parent.mkdir(parents=True)
        original.write_text("# before Kael\n")
        zsh = self.home / ".zshrc"
        zsh.write_text("export ORIGINAL=yes\n")
        self.bootstrap("--headless")
        self.bootstrap("--headless")
        zsh.write_text(zsh.read_text() + "export AFTER=yes\n")
        local = self.home / ".codex/config.toml"
        local.write_text("# user edit\n")
        private = self.home / ".local/share/kael-terminal"
        binary = private / "bin/kael"
        extra = private / "bin/my-script"
        extra.touch()
        link = private / "bin/node"
        package = private / "opt" / ("node-" + "a" * 64)
        package.mkdir()
        (package / "node").touch()
        link.symlink_to(package / "node")

        def uninstall(*options):
            return subprocess.check_output([ROOT / "uninstall.sh", *options], env=self.env, text=True)

        self.assertIn(str(binary), uninstall("--dry-run"))
        self.assertTrue(binary.exists())
        self.assertTrue(link.exists())
        self.assertIn("保留本地修改", uninstall())
        self.assertFalse(binary.exists())
        self.assertFalse(link.is_symlink())
        self.assertFalse(package.exists())
        self.assertTrue(extra.exists())
        self.assertEqual(original.read_text(), "# before Kael\n")
        self.assertEqual(local.read_text(), "# user edit\n")
        self.assertEqual(zsh.read_text(), "export ORIGINAL=yes\n\nexport AFTER=yes\n")
        self.assertIn("没有活动", uninstall())
