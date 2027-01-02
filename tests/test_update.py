"""Exercise the public updater with a local upstream and an isolated home."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class UpdateTest(unittest.TestCase):
    def test_partial_canvas_installs_keep_profile_and_renderer_dependencies(self):
        plugin = "tabby-tmux-capsule-alignment"
        source = ROOT / "config/tabby/plugins/local" / plugin
        for component in ("pane-layout", "codex-sessions", "file-drop", "path-links"):
            with self.subTest(component=component), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                tabby = home / "my tabby"
                tabby.mkdir()
                profile = tabby / "config.yaml"
                custom = "kaelEffects:\n  paneLayout: false\ncustom: keep\n"
                profile.write_text(custom)
                env = {"HOME": tmp, "PATH": "/usr/bin:/bin", "TABBY_CONFIG_DIRECTORY": str(tabby)}

                def install(*args):
                    return subprocess.check_output(
                        [ROOT / "install.sh", "--no-tui", "--only", component, *args],
                        env=env, text=True, timeout=15)

                target = tabby / "plugins/local" / plugin
                plan = install("--dry-run", "--incremental")
                self.assertIn("pane-layout.js", plan)
                self.assertNotIn("config.yaml", plan)
                self.assertNotIn("重启 Tabby", plan)
                self.assertFalse(target.exists())
                result = install("--incremental")
                self.assertIn("重启 Tabby", result)
                self.assertIn("独立窗格布局", result)
                self.assertEqual(profile.read_text(), custom)
                for name in ("renderer.js", "pane-layout.js", "popup-edges.js", "canvas-pane-borders.js",
                             "pane-drop.js", "pane-damage.js", "border-glow.js", "graphical-menus.js",
                             "pane-motion.js", "pane-open.js", "status-motion.js", "eza-icons.json"):
                    self.assertEqual((target / name).read_bytes(), (source / name).read_bytes())
                if node := shutil.which("node"):
                    subprocess.run([node, "-e", "require(process.argv[1])", target / "renderer.js"],
                                   env=env, check=True, timeout=5)
                if component == "pane-layout":
                    borders = home / ".config/tmux/independent-borders.conf"
                    self.assertIn("align=centre,fg=#a5bb8b", borders.read_text())
                    self.assertNotIn("@@TMUX_BASE@@", borders.read_text())
                    self.assertFalse((home / ".config/tmux/path_links.py").exists())
                    self.assertEqual((tabby / "plugins/node_modules" / plugin).resolve(), target)
                    for path in source.iterdir():
                        if path.is_file():
                            self.assertEqual((target / path.name).read_bytes(), path.read_bytes())
                    (target / "renderer.js").write_text("// local\n")
                    borders.write_text("# custom settings\n")
                    unchanged = install("--incremental")
                    self.assertIn("保留本地修改", unchanged)
                    self.assertNotIn("重启 Tabby", unchanged)
                    self.assertEqual((target / "renderer.js").read_text(), "// local\n")
                    self.assertEqual(borders.read_text(), "# custom settings\n")

    def test_fast_forward_preview_conflict_and_rollback(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            src, checkout, home = base / "origin", base / "user", base / "home"
            home.mkdir()
            src.mkdir()
            for name in ("config", "bin", "libexec", "vendor/tmux-sessionx"):
                shutil.copytree(ROOT / name, src / name, ignore=shutil.ignore_patterns("__pycache__"))
            for name in ("install.sh", "update.sh"):
                shutil.copy2(ROOT / name, src / name)

            def run(*args, cwd=checkout, success=True):
                result = subprocess.run(args, cwd=cwd, capture_output=True, text=True,
                                        env={"HOME": str(home), "PATH": "/usr/bin:/bin",
                                             "GIT_CONFIG_NOSYSTEM": "1"}, timeout=20)
                self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
                return result.stdout

            def publish():
                run("git", "add", ".", cwd=src)
                run("git", "-c", "user.name=test", "-c", "user.email=test@example.org",
                    "commit", "-m", "release", cwd=src)

            run("git", "init", "-b", "main", cwd=src)
            publish()
            run("git", "clone", str(src), str(checkout), cwd=base)
            run("./install.sh", "--headless")
            # Simulate a pre-updater installation with only per-run journals.
            state = home / ".local/state/kael-terminal"
            profile = state / "deployment.json"
            profile.unlink()
            journal = next((state / "backups").glob("*/manifest.json"))
            entries = json.loads(journal.read_text())
            journal.write_text(json.dumps([e for e in entries if e["target"] != str(profile)]))
            gitoui = home / ".config/gitoui/config.toml"
            codex = home / ".codex/config.toml"
            original = gitoui.read_bytes()
            codex.write_text("# personal\n")
            for name in ("gitoui", "codex"):
                with (src / f"config/{name}/config.toml").open("a") as file:
                    file.write("# release 2\n")
            publish()
            initial = run("git", "rev-parse", "HEAD")
            self.assertIn(str(gitoui), run("./update.sh", "--dry-run"))
            self.assertEqual(run("git", "rev-parse", "HEAD"), initial)
            self.assertFalse(profile.exists())
            self.assertEqual(gitoui.read_bytes(), original)
            self.assertIn("保留本地修改", run("./update.sh"))
            self.assertTrue(json.loads(profile.read_text())["headless"])
            self.assertEqual(codex.read_text(), "# personal\n")
            self.assertEqual(gitoui.read_bytes(), original + b"# release 2\n")
            self.assertFalse((home / ".config/tabby").exists())
            modified = gitoui.stat().st_mtime_ns
            run("./update.sh")
            self.assertEqual(gitoui.stat().st_mtime_ns, modified)
            run("./install.sh", "rollback")
            self.assertEqual(gitoui.read_bytes(), original)
            run("./update.sh", "--local")
            self.assertEqual(gitoui.read_bytes(), original + b"# release 2\n")
            (checkout / "untracked").touch()
            run("./update.sh", success=False)

    def test_completion_update_preserves_tabby_customizations(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            target = home / ".config/tabby/config.yaml"
            target.parent.mkdir(parents=True)
            original = ("hotkeys:\n  toggle-window:\n    - Ctrl-Space\n  search:\n  - Ctrl-F\n"
                        "  agentdeck-repair:\n    - Ctrl-R\n  other:\n    - Ctrl-F\ncustom: keep\n")
            target.write_text(original)
            env = {"HOME": tmp, "PATH": "/usr/bin:/bin"}
            def deploy(*args):
                return subprocess.check_output([ROOT / "install.sh", *args], env=env, text=True)
            deploy("--only", "completion")
            self.assertEqual(target.read_text(), original.replace("Ctrl-", "Ctrl-Alt-", 3))
            for module in ("completion.zsh", "completion-sources.zsh", "completion-actions.zsh",
                           "completion-view.zsh", "completion-data.py"):
                self.assertTrue((home / ".config/kael-terminal" / module).exists())
            self.assertNotIn("config.yaml", deploy("--only", "completion", "--dry-run"))
            deploy("rollback")
            self.assertEqual(target.read_text(), original)
