#!/usr/bin/env python3
"""Install the tracked terminal configuration and keep a per-run rollback journal."""

import argparse
from contextlib import nullcontext
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import tarfile
from dataclasses import dataclass

from terminal_ui import Console

ui = Console()
ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config"
HOME = Path.home()


def location(variable, default):
    value = os.environ.get(variable)
    return Path(value).expanduser().absolute() if value else default


XDG_CONFIG = location("XDG_CONFIG_HOME", HOME / ".config")
XDG_DATA = location("XDG_DATA_HOME", HOME / ".local/share")
XDG_STATE = location("XDG_STATE_HOME", HOME / ".local/state")
CODEX = location("CODEX_HOME", HOME / ".codex")
TABBY = location("TABBY_CONFIG_DIRECTORY", XDG_CONFIG / "tabby")
ATUIN = location("ATUIN_CONFIG_DIR", location("ATUIN_HOME", HOME / ".atuin"))
SSHUB = location("SSHUB_CONFIG_DIR", location(
    "SSH_LAUNCHER_CONFIG_DIR",
    HOME / (".config/sshub" if os.environ.get("SSHUB_DATA_DIR") or
            os.environ.get("SSH_LAUNCHER_DATA_DIR") else ".local/share/sshub/profiles/default"),
))
ZSHRC = location("ZDOTDIR", HOME) / ".zshrc"
DATA = XDG_DATA / "kael-terminal"
STATE = XDG_STATE / "kael-terminal"
FONT_DIR = XDG_DATA / "fonts" / "kael-terminal"
BEGIN = b"# >>> kael-terminal >>>"
END = b"# <<< kael-terminal <<<"
LEGACY_ZSHRC = "dbb541a13f8cffb9b1ee3f7298bcc7f008b3651b174c33b631e181aa94053073"
PLUGINS = CONFIG / "tabby/plugins"
CANVAS_PLUGIN = TABBY / "plugins/local/tabby-tmux-capsule-alignment"
YAZI_KEYMAP_HEADER = b"# Kael bindings for installed Yazi plugins.\n"


@dataclass
class File:
    target: Path
    content: bytes = b""
    mode: int = 0o644
    link: str | None = None

    def fingerprint(self):
        if self.link is not None:
            return {"link": self.link}
        return {"sha256": hashlib.sha256(self.content).hexdigest(), "mode": self.mode}

    def install(self):
        self.target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".kael-", dir=self.target.parent) as work:
            temporary = Path(work) / "file"
            if self.link is not None:
                temporary.symlink_to(self.link)
            else:
                temporary.write_bytes(self.content)
                temporary.chmod(self.mode)
            temporary.replace(self.target)


class UnsupportedFileType(ValueError):
    """A deployment path contains a directory or special file."""


def read_file(path):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return None
    if stat.S_ISLNK(mode):
        return File(path, link=os.readlink(path))
    if not stat.S_ISREG(mode):
        raise UnsupportedFileType(f"部署目标不是普通文件或链接：{path}")
    return File(path, path.read_bytes(), stat.S_IMODE(mode))


def file_fingerprint(file):
    return None if file is None else file.fingerprint()


def managed_zshrc():
    original = ZSHRC.read_bytes() if ZSHRC.exists() else b""
    managed = (CONFIG / "zsh/zshrc").read_bytes()
    if hashlib.sha256(original).hexdigest() == LEGACY_ZSHRC:
        return managed
    if BEGIN in original or END in original:
        pattern = re.compile(rb"(?m)^" + re.escape(BEGIN) + rb"\r?\n[\s\S]*?^" +
                             re.escape(END) + rb"(?:\r?\n|\Z)")
        if original.count(BEGIN) != 1 or original.count(END) != 1 or not pattern.search(original):
            raise ValueError(f"配置片段标记不完整：{ZSHRC}")
        return pattern.sub(lambda _: managed, original, count=1)
    if original:
        return original + (b"" if original.endswith(b"\n") else b"\n") + b"\n" + managed
    return managed


def tmux_quote(path):
    escaped = str(path).replace("\\", "\\\\").replace('"', '\\"').replace("$", "\\$")
    return '"' + escaped + '"'


def tabby_dependencies():
    return json.loads((PLUGINS / "package.json").read_bytes())["dependencies"]


def nvim_config_files():
    nvim = XDG_CONFIG / "nvim"
    init_lua = nvim / "init.lua"
    init_vim = nvim / "init.vim"
    lazy_config = nvim / "lua/config/lazy.lua"
    extensions = ("lua/plugins/kael-statusline.lua", "lua/kael/statusline-icons.json", "lua/kael/blink-icons.json",
                  "lua/kael/tmux-statusline.lua", "lua/kael/delete-motion.lua", "lua/kael/dashboard.lua",
                  "lua/plugins/gitoui.lua", "lua/plugins/codex.lua")
    mapping = {}

    if init_lua.exists() or init_lua.is_symlink():
        entry = init_lua.read_bytes() if init_lua.is_file() and not init_lua.is_symlink() else b""
        lazy_setup = lazy_config.read_bytes() if lazy_config.is_file() else b""
        local_profile = (entry == b'require("config.lazy")\n' and
                         lazy_setup == (CONFIG / "nvim/lua/config/lazy.lua").read_bytes())
        if not (entry.startswith(b"-- Managed by kael-terminal.\n") or local_profile):
            if b"LazyVim/LazyVim" in lazy_setup:
                return {f"nvim/{relative}": nvim / relative for relative in extensions}
            return mapping
        mapping["nvim/init.lua"] = init_lua
    elif init_vim.exists() or init_vim.is_symlink():
        if not init_vim.is_file() or init_vim.is_symlink():
            return mapping
        entry = init_vim.read_bytes()
        if entry != (CONFIG / "vim/init.vim").read_bytes() and not entry.startswith(b'" Managed by kael-terminal.\n'):
            return mapping
        mapping["vim/kael-init.vim"] = init_vim
        mapping["nvim/init.lua"] = nvim / "lua/kael/init.lua"
    else:
        mapping["nvim/init.lua"] = init_lua

    for relative in ("lazy-lock.json", "lua/config/lazy.lua", "lua/config/options.lua",
                     "lua/plugins/appearance.lua", "lua/plugins/editor.lua",
                     "lua/plugins/markdown.lua", "lua/kael/markdown-sixel.lua",
                     "lua/kael/markdown-math.lua", "lua/kael/render-markdown-math.cjs", *extensions):
        mapping[f"nvim/{relative}"] = nvim / relative
    return mapping


def yazi_plugin_settings(directory):
    tools = {"git": ("git",), "piper": ("glow", "bat"), "ouch": ("ouch",)}
    settings = {"yazi.toml": b"", "keymap.toml": b""}
    for plugin in sorted((CONFIG / "yazi/plugin-settings").iterdir()):
        if not (directory / "plugins" / f"{plugin.name}.yazi/main.lua").is_file():
            continue
        if not all(shutil.which(command) for command in tools.get(plugin.name, ())):
            continue
        for name in settings:
            fragment = plugin / name
            if fragment.is_file():
                settings[name] += b"\n" + fragment.read_bytes()
    return settings


def tmux_manual():
    # Use the manual shipped with the same source snapshot as the custom build.
    archive = ROOT / "vendor/tmux/independent-borders.tar.gz"
    with tarfile.open(archive, "r:gz") as package:
        for member in package:
            if member.isfile() and member.name.endswith("/tmux.1"):
                with package.extractfile(member) as source:
                    return File(DATA / "share/man/man1/kael-tmux.1", source.read())
    raise ValueError(f"缺少 tmux 手册：{archive}")


COMPLETION_FILES = ("completion.zsh", "completion-sources.zsh", "completion-view.zsh",
                    "completion-actions.zsh", "completion-data.py", "terminal-tools.zsh")


def completion_hotkeys():
    """Change only the conflicting defaults in an existing Tabby profile."""
    profile = read_file(TABBY / "config.yaml")
    if profile is None or profile.link is not None:
        return None
    text = profile.content.decode()
    for action, key in (("toggle-window", "Space"), ("search", "F"), ("agentdeck-repair", "R")):
        pattern = rf"^(  {action}:\r?\n +-[ ]+)Ctrl-{key}(?=\r?$)"
        text = re.sub(pattern, rf"\g<1>Ctrl-Alt-{key}", text, flags=re.M)
    return File(profile.target, text.encode(), profile.mode)


def config_files(headless, tabby_modules, tudo_official=False):
    zsh = os.path.abspath(shutil.which("zsh") or "/usr/bin/zsh")
    tokens = {
        "@@TMUX_STATUS@@": tmux_quote(XDG_CONFIG / "tmux/status.conf"),
        "@@PATH_HELPER@@": tmux_quote(XDG_CONFIG / "tmux/path_links.py"),
        "@@TMUX_BASE@@": tmux_quote(HOME / ".tmux.conf"),
        "@@TMUX_INDEPENDENT@@": tmux_quote(XDG_CONFIG / "tmux/independent-borders.conf"),
        "@@TMUX_SESSIONX@@": tmux_quote(DATA / "plugins/tmux-sessionx/sessionx.tmux"),
        "@@ZSH@@": tmux_quote(zsh),
        '"@@TABBY_ZSH@@"': json.dumps(zsh, ensure_ascii=False),
        "@@ADA_PYTHON@@": json.dumps(shutil.which("/usr/bin/python3") or "python3"),
        "@@ADA_SCRIPT@@": json.dumps(str(CODEX / "statusline/ada-usage-statusline/statusline.py"),
                                    ensure_ascii=False),
    }
    files = [
        File(ZSHRC, managed_zshrc(), 0o600),
        File(DATA / "bin/kael", (ROOT / "bin/kael").read_bytes(), 0o755),
        File(DATA / "bin/kael_ui.py", (ROOT / "bin/kael_ui.py").read_bytes()),
        File(DATA / "bin/kael-tmux", (ROOT / "bin/kael-tmux").read_bytes(), 0o755),
        File(DATA / "bin/codex-sixel", (ROOT / "bin/codex-sixel").read_bytes(), 0o755),
    ]
    if (ROOT / "vendor/tmux/independent-borders.tar.gz").is_file():
        files.append(tmux_manual())
    sessionx = ROOT / "vendor/tmux-sessionx"
    for source in sorted((sessionx / "scripts").glob("*.sh")):
        files.append(File(DATA / "plugins/tmux-sessionx/scripts" / source.name,
                          source.read_bytes(), 0o755 if os.access(source, os.X_OK) else 0o644))
    files.append(File(DATA / "plugins/tmux-sessionx/sessionx.tmux",
                      (sessionx / "sessionx.tmux").read_bytes(), 0o755))
    files.append(File(DATA / "plugins/tmux-sessionx/LICENSE",
                      (sessionx / "LICENSE").read_bytes()))
    if tudo_official:
        tudo_config = location("TUDO_CONFIG", XDG_CONFIG / "tudo/config.json")
        current = read_file(tudo_config)
        if current is not None:
            config = json.loads(tudo_config.read_bytes())
            if config.get("theme") == "kael-tmux":
                if current.link is not None:
                    raise ValueError(f"Tudo 配置是链接，请先手动调整主题：{tudo_config}")
                config["theme"] = "catppuccin-mocha"
                content = json.dumps(config, ensure_ascii=False, indent=2).encode()
                if current.content.endswith(b"\n"):
                    content += b"\n"
                files.append(File(tudo_config, content, current.mode))
    for relative in ("config.toml", "themes/kael.toml"):
        files.append(File(SSHUB / relative, (CONFIG / "sshub" / relative).read_bytes(), 0o600))
    yazi = XDG_CONFIG / "yazi"
    yazi_plugins = yazi_plugin_settings(yazi)
    keymap = yazi / "keymap.toml"
    if yazi_plugins["keymap.toml"] or (keymap.is_file() and keymap.read_bytes().startswith(YAZI_KEYMAP_HEADER)):
        current = keymap.read_bytes() if keymap.is_file() else b""
        custom = re.match(rb"(?s)^# >>> kael shortcuts >>>\n.*?# <<< kael shortcuts <<<\n", current)
        files.append(File(keymap, (custom[0] if custom else b"") + YAZI_KEYMAP_HEADER + yazi_plugins["keymap.toml"]))
    mapping = {
        **{f"zsh/{name}": XDG_CONFIG / "kael-terminal" / name for name in COMPLETION_FILES},
        "tmux/tmux.conf": HOME / ".tmux.conf",
        "tmux/status.conf": XDG_CONFIG / "tmux/status.conf",
        "tmux/independent-borders.conf": XDG_CONFIG / "tmux/independent-borders.conf",
        "tmux/codex_markdown.py": XDG_CONFIG / "tmux/codex_markdown.py",
        "tmux/codex_data.py": XDG_CONFIG / "tmux/codex_data.py",
        "tmux/codex_sessions.py": XDG_CONFIG / "tmux/codex_sessions.py",
        "tmux/codex_resume.py": XDG_CONFIG / "tmux/codex_resume.py",
        "tmux/status_client.py": XDG_CONFIG / "tmux/status_client.py",
        "tmux/status.py": XDG_CONFIG / "tmux/status.py",
        "tmux/monitor.py": XDG_CONFIG / "tmux/monitor.py",
        "tmux/usage.py": XDG_CONFIG / "tmux/usage.py",
        "tmux/usage_actions.py": XDG_CONFIG / "tmux/usage_actions.py",
        "nvim/after/plugin/kael-keys.lua": XDG_CONFIG / "nvim/after/plugin/kael-keys.lua",
        "tmux/keyapps.py": XDG_CONFIG / "tmux/keyapps.py",
        "tmux/shortcuts.py": XDG_CONFIG / "tmux/shortcuts.py",
        "tmux/palette.py": XDG_CONFIG / "tmux/palette.py",
        "tmux/pane-task.py": XDG_CONFIG / "tmux/pane-task.py",
        "starship/starship.toml": XDG_CONFIG / "starship.toml",
        "starship/git-host.py": XDG_CONFIG / "starship/git-host.py",
        "codex/config.toml": CODEX / "config.toml",
        "codex/ada-statusline.py": CODEX / "statusline/ada-usage-statusline/statusline.py",
        "yazi/yazi.toml": XDG_CONFIG / "yazi/yazi.toml",
        "yazi/theme.toml": XDG_CONFIG / "yazi/theme.toml",
        "yazi/init.lua": XDG_CONFIG / "yazi/init.lua",
        "btop/btop.conf": XDG_CONFIG / "btop/btop.conf",
        "atuin/config.toml": ATUIN / "config.toml",
        "glow/glow.yml": XDG_CONFIG / "glow/glow.yml",
        "gitoui/config.toml": XDG_CONFIG / "gitoui/config.toml",
        "gitoui/themes/kael-tmux.toml": XDG_CONFIG / "gitoui/themes/kael-tmux.toml",
        "vim/vimrc": HOME / ".vimrc",
    }
    mapping.update(nvim_config_files())
    if not headless:
        mapping["tmux/path_links.py"] = XDG_CONFIG / "tmux/path_links.py"
        pattern = PLUGINS / "local/tabby-tmux-capsule-alignment/path-patterns.json"
        files.append(File(XDG_CONFIG / "tmux/path-patterns.json", pattern.read_bytes()))
        mapping["tabby/config.yaml"] = TABBY / "config.yaml"
        for source in sorted(PLUGINS.rglob("*")):
            relative = source.relative_to(PLUGINS)
            if source.is_file() and not {"node_modules", "__pycache__"}.intersection(relative.parts):
                mapping[str(source.relative_to(CONFIG))] = TABBY / "plugins" / relative
        for name, dependency in tabby_dependencies().items():
            target = TABBY / "plugins/node_modules" / name
            if dependency.startswith("file:"):
                if target.is_dir() and not target.is_symlink():
                    raise ValueError(f"本地 Tabby 插件目录与托管链接冲突：{target}")
                files.append(File(target, link=f"../local/{name}"))
            elif tabby_modules and (target.is_symlink() or not target.is_dir()):
                source = tabby_modules.absolute() / name
                if not (source / "package.json").is_file():
                    raise ValueError(f"Tabby 插件未安装：{source}")
                files.append(File(target, link=str(source)))
        yazi_icons = "yazi/plugins/kael-yazi-icons.yazi/main.lua"
        mapping[yazi_icons] = XDG_CONFIG / yazi_icons
        for variant in ("dark", "light"):
            flavor = f"yazi/flavors/kael-icons-{variant}.yazi/flavor.toml"
            files.append(File(XDG_CONFIG / flavor, (CONFIG / flavor).read_bytes()))
        for source in sorted((ROOT / "fonts").glob("*/*.ttf")):
            files.append(File(FONT_DIR / source.name, source.read_bytes()))
        license_source = ROOT / "fonts/SauceCodeProNF/LICENSE.txt"
        files.append(File(FONT_DIR / "SauceCodePro-LICENSE.txt", license_source.read_bytes()))
    for relative, target in mapping.items():
        content = (CONFIG / relative).read_bytes()
        if relative == "tabby/config.yaml" and target.is_file():
            shortcuts = XDG_CONFIG / "kael-terminal/shortcuts.json"
            if shortcuts.is_file() and any(n.startswith("tabby:") for n in json.loads(shortcuts.read_text())):
                block = re.compile(rb"^hotkeys:[^\n]*\n(?:[ \t]+[^\n]*\n|\n)*", re.M)
                saved = block.search(target.read_bytes())
                if saved:
                    content = block.sub(lambda _: saved[0], content, count=1)
        if relative == "yazi/yazi.toml":
            content += yazi_plugins["yazi.toml"]
        if relative == "yazi/theme.toml" and not headless:
            content += b'\n[flavor]\ndark = "kael-icons-dark"\nlight = "kael-icons-light"\n'
        for token, replacement in tokens.items():
            content = content.replace(token.encode(), replacement.encode())
        mode = 0o600 if target in (CODEX / "config.toml", TABBY / "config.yaml") else 0o644
        files.append(File(target, content, mode))
    return files


def journal():
    backups = STATE / "backups"
    backups.mkdir(mode=0o700, parents=True, exist_ok=True)
    prefix = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ-")
    return Path(tempfile.mkdtemp(prefix=prefix, dir=backups))


PROFILE = STATE / "deployment.json"


def previous_deployment():
    if PROFILE.is_file():
        return json.loads(PROFILE.read_bytes())
    # Before deployment profiles, each journal recorded only changed files.
    known = {}
    for path in sorted((STATE / "backups").glob("*/manifest.json")):
        if not (path.parent / "restored").exists():
            for entry in json.loads(path.read_bytes()):
                known[entry["target"]] = entry["after"]
    tabby = str(TABBY / "config.yaml") in known
    return {"files": known, "headless": not tabby,
            "bootstrap": (DATA / "bin/node").is_symlink() or (DATA / "bin/gitoui.inputs").exists()}


def update(args):
    profile = previous_deployment()
    if not profile["files"]:
        raise ValueError("没有找到部署记录，请先运行 ./bootstrap.sh 或 ./install.sh。")
    headless = args.headless or (not args.terminal and profile["headless"])
    options = []
    if headless:
        options.append("--headless")
    if args.dry_run:
        options.append("--dry-run")
    if profile["bootstrap"] and not args.config_only:
        command = [str(ROOT / "bootstrap.sh"), "--incremental"]
    else:
        command = [str(ROOT / "install.sh"), "--incremental"]
        if profile["bootstrap"]:
            command.append("--tudo-official")
    os.execv(command[0], command + options)


def disk_scanner():
    """Build the optional parallel scanner, retaining du on minimal hosts."""
    compiler = shutil.which("cc") or shutil.which("gcc")
    if not compiler or not sys.platform.startswith("linux"):
        return None
    with tempfile.TemporaryDirectory() as tmp:
        binary = Path(tmp) / "usage-disk"
        try:
            subprocess.run([compiler, "-O2", "-fopenmp", CONFIG / "tmux/usage_disk.c",
                            "-o", binary], check=True, stderr=subprocess.PIPE)
            return File(XDG_CONFIG / "tmux/usage-disk", binary.read_bytes(), 0o755)
        except (OSError, subprocess.CalledProcessError):
            ui.status("!", "无法编译磁盘扫描器，保留现有扫描器或使用 GNU du")
            return None


def apply(args):
    changes = []
    files = config_files(args.headless, args.tabby_modules, args.tudo_official)
    # The renderer imports other local modules at load time. Ship the bundle
    # together so partial installs also work on older Tabby installations.
    canvas = {file.target for file in files if CANVAS_PLUGIN in file.target.parents}
    handbook = {DATA / "bin/kael", DATA / "bin/kael_ui.py",
                XDG_CONFIG / "tmux/shortcuts.py", XDG_CONFIG / "tmux/keyapps.py"}
    if args.only == "kael":
        files = [file for file in files if file.target in handbook]
    elif args.only == "tmux-usage":
        targets = {XDG_CONFIG / "tmux" / name for name in ("usage.py", "usage_actions.py")}
        files = [file for file in files if file.target in targets]
    elif args.only == "codex-sessions":
        targets = handbook | {XDG_CONFIG / "tmux" / name for name in
                              ("status.py", "status_client.py", "status.conf", "monitor.py", "usage.py", "usage_actions.py", "codex_sessions.py",
                               "codex_data.py", "codex_markdown.py", "codex_resume.py", "palette.py")}
        targets.update((DATA / "bin/codex-sixel", XDG_CONFIG / "kael-terminal/terminal-tools.zsh"))
        # Keep the optional image lookup helper scoped to the path tools.
        targets.update(path for path in canvas if path.suffix in (".js", ".json"))
        files = [file for file in files if file.target in targets]
    elif args.only == "shortcuts":
        targets = {*handbook, HOME / ".tmux.conf", XDG_CONFIG / "tmux/status_client.py", XDG_CONFIG / "tmux/status.py",
                   XDG_CONFIG / "kael-terminal/completion-sources.zsh",
                   XDG_CONFIG / "kael-terminal/terminal-tools.zsh",
                   XDG_CONFIG / "kael-terminal/completion.zsh",
                   XDG_CONFIG / "nvim/after/plugin/kael-keys.lua",
                   *(XDG_CONFIG / "tmux" / name for name in
                     ("palette.py", "monitor.py", "usage.py", "usage_actions.py", "independent-borders.conf"))}
        files = [file for file in files if file.target in targets]
    elif args.only == "tmux-sessionx":
        plugin_dir = DATA / "plugins/tmux-sessionx"
        files = [file for file in files if file.target == HOME / ".tmux.conf" or
                 file.target in handbook or
                 file.target in (XDG_CONFIG / "tmux/palette.py", XDG_CONFIG / "tmux/monitor.py", XDG_CONFIG / "tmux/usage.py",
                                 XDG_CONFIG / "tmux/usage_actions.py") or
                 plugin_dir in file.target.parents]
    elif args.only in ("file-drop", "path-links", "pane-layout"):
        targets = canvas | {TABBY / "plugins/node_modules" / CANVAS_PLUGIN.name,
                            XDG_CONFIG / "tmux/independent-borders.conf"}
        if args.only != "pane-layout":
            targets.update(XDG_CONFIG / "tmux" / name for name in ("path_links.py", "path-patterns.json"))
        files = [file for file in files if file.target in targets]
    elif args.only == "blink-icons":
        targets = {XDG_CONFIG / "nvim/lua/plugins/kael-statusline.lua",
                   XDG_CONFIG / "nvim/lua/kael/blink-icons.json",
                   *(FONT_DIR / f"StarshipPromptIcons-{style}.ttf" for style in ("Regular", "Bold"))}
        files = [file for file in files if file.target in targets]
    elif args.only == "completion":
        targets = {*(XDG_CONFIG / "kael-terminal" / name for name in COMPLETION_FILES),
                   TABBY / "plugins/local/tabby-tmux-capsule-alignment/blink-menu.js",
                   TABBY / "plugins/local/tabby-tmux-capsule-alignment/eza-icons.json",
                   *(FONT_DIR / f"StarshipPromptIcons-{style}.ttf" for style in ("Regular", "Bold")),
                   *handbook}
        files = [file for file in files if file.target in targets]
        if not args.headless and (hotkeys := completion_hotkeys()):
            files.append(hotkeys)
    if any(file.target == XDG_CONFIG / "tmux/usage.py" for file in files):
        scanner = disk_scanner()
        if scanner:
            files.append(scanner)
    profile = previous_deployment()
    known = profile["files"]
    for new in files:
        before = read_file(new.target)
        key = str(new.target)
        if file_fingerprint(before) != new.fingerprint():
            if args.incremental and file_fingerprint(before) != known.get(key):
                ui.kept.append(("保留本地修改", new.target))
                continue
            changes.append((new, before))
        # A shortcut-only patch must not claim ownership of unrelated local settings.
        if (args.only == "completion" and new.target == TABBY / "config.yaml"
                and file_fingerprint(before) != known.get(key)):
            continue
        known[key] = new.fingerprint()
    if not args.only:
        # Retire only an unmodified copy of the former preview launcher.
        retired = DATA / "codex-tabby-preview.py"
        old = read_file(retired)
        if old and old.link is None and old.fingerprint()["sha256"] == (
                "5e236f064407a893929b0d1e4a26cc600d9d5ed9d780b823f5acbbf2e17c55a2"):
            changes.append((None, old))
            known.pop(str(retired), None)
        profile.pop("terminal", None)
        profile.update(headless=args.headless,
                       bootstrap=args.bootstrap or profile["bootstrap"])
    state = File(PROFILE, json.dumps(profile, sort_keys=True, ensure_ascii=False).encode(), 0o600)
    previous = read_file(PROFILE)
    if state.fingerprint() != file_fingerprint(previous):
        changes.append((state, previous))
    write_changes(changes, args.dry_run, args.incremental and not args.only)
    # Repair servers left behind by an earlier updater even on a no-op run.
    if args.incremental and not args.dry_run and not args.only:
        from tmux_update import activate
        try:
            activate(location("KAEL_TMUX_BIN", DATA / "bin/tmux"), XDG_CONFIG,
                     CONFIG / "tmux", ui.status, pane_layout=not args.headless)
        except OSError as exc:
            ui.status("!", f"无法检查 tmux 状态栏：{exc}")
    if (not args.dry_run and not args.headless and
            any(new and new.target in canvas for new, _ in changes)):
        ui.status("!", "请重启 Tabby 加载新版绘制插件。")
        if args.only and any(new and new.target.parent == CANVAS_PLUGIN and
                             new.target.name in {"pane-layout.js", "border-glow.js", "pane-drop.js"}
                             for new, _ in changes):
            ui.status("!", "独立窗格布局、本地边框动画与拖动预览需要新版定制 tmux。若仍在使用旧版，请先重建，"
                      "等现有会话正常结束后再启动服务。")


def write_changes(changes, dry_run, incremental=False):
    plan = [("移除并备份" if new is None else "更新并备份" if before else "添加",
             (new or before).target) for new, before in changes]
    # A configuration-only update still needs a review entry when files match
    # but an existing server has not picked up the new bindings yet.
    if incremental and dry_run:
        plan.append(("状态栏", "检查运行中的 Kael tmux，补齐缺失的状态栏入口（保留会话）"))
    ui.plan(plan, dry_run)
    if not changes:
        print("没有需要写入的配置。" if incremental else "配置已是当前版本。")
        return
    if dry_run:
        return

    backup = journal()
    manifest = []
    for index, (new, before) in enumerate(changes):
        ui.step(10 + 35 * index // len(changes), "备份", index, len(changes), (new or before).target)
        snapshot = str(index)
        if before is not None:
            File(backup / snapshot, before.content, before.mode, before.link).install()
        manifest.append({"target": str((new or before).target), "snapshot": snapshot,
                         "before": file_fingerprint(before), "after": file_fingerprint(new)})
    File(backup / "manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode(),
         0o600).install()
    ui.status("SAVE", f"回滚备份位于 {backup}")
    try:
        for index, (new, before) in enumerate(changes):
            ui.step(45 + 50 * index // len(changes), "写入" if new else "移除", index, len(changes),
                    (new or before).target)
            if new is None:
                before.target.unlink()
            else:
                new.install()
    except (OSError, KeyboardInterrupt):
        restore(backup, manifest, force=False, dry_run=False)
        raise
    refresh_fonts(manifest)


def tool_paths():
    """Only remove private build products, never system packages or shared caches."""
    for name in ("tmux", "tmux.build", "tmux.inputs", "gitoui", "gitoui.inputs",
                 "sshub", "sshub.inputs"):
        path = DATA / "bin" / name
        if path.is_file() and not path.is_symlink():
            yield path
    if (DATA / "codex-preview").is_symlink():
        yield DATA / "codex-preview"
    managed_links = {"node", "npm", "codex", "ya", "fd", "_ouch", "ouch.1",
                     "ouch-compress.1", "ouch-decompress.1", "ouch-list.1"}
    for row in (ROOT / "libexec/releases.tsv").read_text().splitlines():
        if row and not row.startswith("#"):
            managed_links.add(row.split()[0])
    for directory in ("bin", "share/zsh/site-functions", "share/man/man1"):
        folder = DATA / directory
        if folder.is_symlink():
            continue
        for path in folder.glob("*"):
            if path.name in managed_links and path.is_symlink() and (
                    path.resolve().is_relative_to(DATA.resolve()) or path.name == "fd"
                    and path.resolve().name == "fdfind"):
                yield path
    if not (DATA / "opt").is_symlink():
        for path in (DATA / "opt").glob("*"):
            package, _, digest = path.name.rpartition("-")
            if path.name == "rust" or (package in managed_links | {"tabby-plugins"}
                                       and re.fullmatch(r"[a-f0-9]{64}", digest)):
                yield path
    yield DATA / "lib/node_modules/@openai/codex"
    yield location("XDG_CACHE_HOME", HOME / ".cache") / "kael-terminal/downloads"


def uninstall(dry_run):
    # Collapse active journals to the pre-install snapshot and the last write.
    journals = []
    first, latest = {}, {}
    for path in sorted((STATE / "backups").glob("*/manifest.json")):
        if (path.parent / "restored").exists():
            continue
        journals.append(path.parent)
        for entry in json.loads(path.read_bytes()):
            target = Path(entry["target"])
            first.setdefault(target, (path.parent, entry))
            latest[target] = entry["after"]
    if not journals:
        print("没有活动的 Kael 部署记录，未移除文件。")
        return

    changes = []
    for target, (backup, entry) in first.items():
        try:
            current = read_file(target)
        except UnsupportedFileType:
            # A plugin manager may replace a managed link with a real directory.
            ui.kept.append(("保留本地修改", target))
            continue
        if file_fingerprint(current) == entry["before"]:
            continue
        if file_fingerprint(current) != latest[target]:
            if target == ZSHRC and current and current.link is None:
                block = (CONFIG / "zsh/zshrc").read_bytes()
                if current.content.count(block) == 1:
                    changes.append((target, File(target, current.content.replace(block, b"", 1), current.mode)))
                    continue
            ui.kept.append(("保留本地修改", target))
            continue
        snapshot = read_file(backup / entry["snapshot"])
        if file_fingerprint(snapshot) != entry["before"]:
            raise ValueError(f"卸载备份不完整：{target}")
        changes.append((target, snapshot))

    tools = []
    if previous_deployment()["bootstrap"]:
        if DATA.is_symlink():
            raise ValueError(f"工具目录是符号链接，未卸载：{DATA}")
        for path in dict.fromkeys(tool_paths()):
            if path in first or not (path.exists() or path.is_symlink()):
                continue
            # Refuse to traverse redirected subdirectories of private roots.
            if path.is_relative_to(DATA) and not path.parent.resolve().is_relative_to(DATA.resolve()):
                raise ValueError(f"工具路径指向部署目录之外：{path}")
            tools.append(path)
    rows = [("恢复" if snapshot else "移除", target) for target, snapshot in changes]
    rows.extend(("移除工具或缓存", path) for path in tools)
    ui.plan(rows, dry_run)
    if dry_run:
        return
    for index, (target, snapshot) in enumerate(changes):
        ui.step(10 + 85 * index // len(rows), "恢复" if snapshot else "移除", index, len(rows), target)
        if snapshot:
            File(target, snapshot.content, snapshot.mode, snapshot.link).install()
        else:
            target.unlink(missing_ok=True)
    for index, path in enumerate(tools, len(changes)):
        ui.step(10 + 85 * index // len(rows), "清理", index, len(rows), path)
        if path.is_symlink() or path.is_file():
            path.unlink()
        elif path.is_dir():
            shutil.rmtree(path)
    for folder in journals:
        File(folder / "restored").install()
    refresh_fonts([{"target": str(target)} for target, _ in changes])
    ui.finish(True)
    ui.status("OK", f"卸载完成。部署备份保留在 {STATE / 'backups'}。请重新打开终端。", "1;32")


def latest_backup():
    for manifest in sorted((STATE / "backups").glob("*/manifest.json"), reverse=True):
        if not (manifest.parent / "restored").exists():
            return manifest
    raise ValueError("没有可回滚的部署。")


def restore(backup, manifest, force, dry_run):
    changes = []
    conflicts = []
    for entry in reversed(manifest):
        target = Path(entry["target"])
        current = file_fingerprint(read_file(target))
        if current == entry["before"]:
            continue
        if current != entry["after"] and not force:
            conflicts.append(str(target))
        snapshot = read_file(backup / entry["snapshot"])
        if file_fingerprint(snapshot) != entry["before"]:
            raise ValueError(f"回滚备份不完整：{target}")
        changes.append((target, snapshot))
    if conflicts:
        raise ValueError("以下配置部署后已被修改，请先保存它们，或显式使用 --force：\n" +
                         "\n".join(conflicts))
    ui.plan((("恢复" if snapshot else "移除", target) for target, snapshot in changes), dry_run)
    if dry_run:
        return
    for index, (target, snapshot) in enumerate(changes):
        ui.step(10 + 85 * index // len(changes), "恢复" if snapshot else "移除", index, len(changes), target)
        if snapshot:
            File(target, snapshot.content, snapshot.mode, snapshot.link).install()
        else:
            target.unlink(missing_ok=True)
    File(backup / "restored").install()
    refresh_fonts(manifest)


def refresh_fonts(manifest):
    if not any(Path(entry["target"]).parent == FONT_DIR for entry in manifest):
        return
    fc_cache = shutil.which("/usr/bin/fc-cache") or shutil.which("fc-cache")
    if fc_cache:
        subprocess.run([fc_cache, "-f", str(FONT_DIR)], check=False)


def doctor(headless):
    paths = os.pathsep.join((str(DATA / "bin"), str(HOME / ".local/bin"), os.environ.get("PATH", "")))
    commands = "zsh tmux codex starship yazi ya ouch tudo zoxide vim fzf eza tree dust btop atuin bat glow gitoui sshub kael kael-tmux"
    if not headless:
        commands += " tabby"
    missing = []
    for command in commands.split():
        executable = shutil.which(command, path=paths)
        label = f"{command:12s} {executable or '缺失'}"
        if ui.tty:
            ui.status("OK" if executable else "--", label, "32" if executable else "33")
        else:
            print(label)
        if not executable:
            missing.append(command)
    custom_tmux = location("KAEL_TMUX_BIN", DATA / "bin/tmux")
    if not os.access(custom_tmux, os.X_OK):
        print(f"定制 tmux    缺失（{custom_tmux}）")
        missing.append("custom tmux")
    if not headless:
        for name in tabby_dependencies():
            if not (TABBY / "plugins/node_modules" / name / "package.json").is_file():
                print(f"Tabby 插件   缺失（{name}）")
                missing.append(name)
    if missing:
        ui.status("WARN", f"缺失 {len(missing)} 项", "1;33")
    else:
        ui.status("OK", "检查通过", "1;32")
    return int(bool(missing))


def main():
    parser = argparse.ArgumentParser(
        prog="./install.sh", add_help=False, allow_abbrev=False,
        usage="./install.sh [apply | doctor | rollback | update | uninstall] [选项]",
        description="部署、检查或回滚 Kael 终端配置",
        epilog="只读浏览  ./install.sh --tui  |  检查  ./install.sh doctor",
    )
    parser.add_argument("-h", "--help", action="help", help="显示此帮助")
    parser.add_argument("action", nargs="?", default="apply", choices=("apply", "rollback", "doctor", "update", "uninstall"))
    parser.add_argument("--headless", action="store_true", help="跳过桌面终端与字体")
    parser.add_argument("--terminal", choices=("tabby",),
                        help="桌面终端配置（默认：tabby）")
    parser.add_argument("--dry-run", action="store_true", help="预览将变更的文件")
    parser.add_argument("--tui", action="store_true", help="只读分页预览，不执行部署或回滚")
    parser.add_argument("--no-tui", action="store_true", help="跳过默认交互确认，直接执行")
    parser.add_argument("--force", action="store_true", help="回滚时允许覆盖后来修改过的配置")
    parser.add_argument("--tabby-modules", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--tudo-official", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--only", choices=("tmux-usage", "codex-sessions", "tmux-sessionx", "completion",
                                           "blink-icons", "shortcuts", "kael", "file-drop", "path-links", "pane-layout"),
                        help="仅部署指定组件及其配置")
    parser.add_argument("--incremental", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--bootstrap", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--config-only", action="store_true", help="仅更新配置")
    if "-h" in sys.argv or "--help" in sys.argv:
        ui.header("INSTALL")
    args = parser.parse_args()
    ui.review = args.dry_run and os.getenv("KAEL_REVIEW") == "1"
    ui.browse = ui.review or args.tui or os.getenv("KAEL_PLAN_TUI") == "1"
    if ui.browse:
        args.dry_run = True
        os.environ["KAEL_PLAN_TUI"] = "1"
    titles = {"apply": "INSTALL", "update": "UPDATE", "doctor": "DOCTOR",
              "rollback": "ROLLBACK", "uninstall": "UNINSTALL"}
    ui.header("UPDATE" if args.incremental else titles[args.action])
    if args.action == "update":
        if not args.dry_run:
            ui.progress(4)
        os.environ["KAEL_UI_TITLE"] = ui.title
        sys.stdout.flush()
        update(args)
    if args.action == "doctor":
        ui.status("SCAN", "检查命令、路径与运行环境")
        return doctor(args.headless)

    operation = {"apply": "增量更新" if args.incremental else "部署配置",
                 "uninstall": "卸载与恢复", "rollback": "回滚配置"}[args.action]
    scope = args.only or ("Headless" if args.headless else "Tabby")
    ui.status("PREVIEW" if args.dry_run else "RUN",
              operation + (f"  /  {scope}" if args.action == "apply" else ""))

    if args.action == "uninstall" and not STATE.exists():
        print("没有活动的 Kael 部署记录，未移除文件。")
        return 0
    if not args.dry_run:
        ui.base = 85 if args.bootstrap else 5 if args.incremental else 0
        ui.progress(0)
        STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    build_lock = nullcontext()
    if args.action == "uninstall" and not args.dry_run and (DATA / "bootstrap.lock").exists():
        build_lock = (DATA / "bootstrap.lock").open("a")
    lock = nullcontext() if args.dry_run else (STATE / "install.lock").open("a")
    with build_lock as building, lock as handle:
        if building:
            fcntl.flock(building, fcntl.LOCK_EX)
        if handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
        if args.action == "uninstall":
            uninstall(args.dry_run)
        elif args.action == "apply":
            apply(args)
        else:
            manifest = latest_backup()
            restore(manifest.parent, json.loads(manifest.read_bytes()), args.force, args.dry_run)
    if ui.approved:
        return 42
    if args.dry_run:
        ui.status("END", "预览结束，未执行变更。")
    elif args.action != "uninstall":
        ui.finish(True)
        ui.status("OK", operation + "完成", "1;32")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError) as error:
        sys.exit(f"[ERR] {error}")
    except KeyboardInterrupt:
        print("[STOP] 操作已中断。", file=sys.stderr)
        sys.exit(130)
    finally:
        ui.finish(False)
