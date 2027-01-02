<div align="center">

# kael-terminal

[简体中文](README.md) · **English**

[![MIT license](https://img.shields.io/badge/License-MIT-26734D?style=flat-square)](LICENSE)
[![Ubuntu and Debian support](https://img.shields.io/badge/Linux-Ubuntu%20%2B%20Debian-355E8D?style=flat-square)](#system-requirements)
[![x86_64 and aarch64 support](https://img.shields.io/badge/Arch-x86__64%20%2B%20aarch64-635B9A?style=flat-square)](#system-requirements)

A terminal workspace for Ubuntu and Debian. Navigate projects with Zsh and Starship, keep work running in a customized tmux session, and browse files, edit code, and review commits with Yazi, Vim, Neovim, and Gitoui. Desktop setup uses Tabby with Sixel. Headless setup is available for servers.

[Installation](#installation) · [Shell and navigation](#shell-and-navigation) · [Finding and reading files](#finding-and-reading-files) · [tmux sessions](#tmux-sessions) · [Tabby desktop terminal](#tabby-desktop-terminal) · [Editors](#editors) · [Git and Gitoui](#git-and-gitoui) · [Codex CLI](#codex-cli) · [Tasks and notes](#tasks-and-notes) · [System tools and runtimes](#system-tools-and-runtimes) · [Configuration and maintenance](#configuration-and-maintenance)

</div>

## Installation

### System requirements

| Item | Requirement |
| --- | --- |
| OS and architecture | Ubuntu or Debian with APT, on `x86_64` or `aarch64` |
| Installer | Git, Bash, and Python 3.10 or later. Run as your regular user. The script calls `sudo` for system package installation |
| Network | Full installation needs access to APT repositories, OpenAI, GitHub, Node.js downloads, npm, and the Cargo registry. Automatic Rust installation also needs `static.rust-lang.org` |
| Desktop environment | The default installer sets up Tabby and fonts. Quit running terminals before deployment |
| Rust toolchain | Bootstrap reuses Rust and Cargo 1.90.0+ from PATH or `${CARGO_HOME:-$HOME/.cargo}/bin` for Gitoui and SSHub. Otherwise it verifies the installer and installs 1.97.1 under `opt/rust` in the Kael data directory, leaving your default toolchain unchanged |
| Optional components | Install Neovim and the Tree-sitter CLI separately. Conda integration uses an existing `~/anaconda3` installation |

### First installation

Run these commands in a terminal. Review the preview, then run the installation command for your environment.

```sh
git clone https://github.com/SprInec/kael-terminal.git
cd kael-terminal
./bootstrap.sh --dry-run
./bootstrap.sh
./install.sh doctor
exec zsh -l
```

On an SSH host or a system without a desktop, preview with `./bootstrap.sh --headless --dry-run`, then run `./bootstrap.sh --headless` and `./install.sh doctor --headless`. In the new Zsh session, run `kael-tmux new-session -A -s dev` to open your first named session. The examples below use paths relative to the repository root.

| Scenario | Command | Result |
| --- | --- | --- |
| Command browser | `kael` | Search with `/`, switch groups with `Tab`, expand with `Enter`, print an example with `p`, quit with `q` |
| Uninstall | `./uninstall.sh` | [Remove Kael and restore the original configuration](#uninstall) |
| Routine updates | `./update.sh` | [Preview and apply incremental updates](#update-check-and-roll-back) using the previous installation mode |
| Full desktop installation | `./bootstrap.sh` | Installs system dependencies and pinned tools, builds tmux, Gitoui, and SSHub, then deploys Tabby, configuration, and fonts |
| Headless installation | `./bootstrap.sh --headless` | Also installs command-line tools and builds Gitoui and SSHub, skipping Tabby, desktop fonts, and the Yazi glyph plugin |
| System dependencies already installed | `./bootstrap.sh --skip-apt` | Skips APT and continues with downloads, builds, and deployment. Preinstall system dependencies including Python 3.10+, `zsh`, and `libdbus-1-dev`. Rust is still installed as needed. Tabby mode also requires `tabby` |
| Configuration only | `./install.sh` or `./install.sh --headless` | Deploys configuration. Desktop mode deploys the local Tabby plugins. The full installer supplies third-party npm plugins |
| Check installation | `./install.sh doctor` or `./install.sh doctor --headless` | Reports the locations of the main executables and checks the custom tmux build and applicable Tabby plugins |

Use `--dry-run` to preview installation or configuration deployment. Deployment backs up user files and links it replaces, including existing Codex and Tabby configuration. To prepare the APT dependencies manually, run the preview without `--skip-apt` to see the package list. After desktop installation, launch `tabby`. Its default local profile opens a Zsh login shell.

If `apt-get update` exits with code 100, for example when a third-party repository reports `NO_PUBKEY`, bootstrap keeps the error visible and tries the available local indexes. These may be outdated. APT signature checks stay enabled and repository settings remain unchanged. If dependency installation fails, bootstrap stops. For missing keys, follow the affected repository’s official instructions and verify with `sudo apt-get update` before retrying.

### Terminal preview

In an interactive terminal, `./bootstrap.sh`, `./install.sh`, `./update.sh` and `./uninstall.sh` open the plan by default. **Tab** cycles categories, **↑/↓** or **j/k** moves, **PgUp/PgDn** changes pages and **Enter** opens details. Press **x** to request execution, **y** to confirm the entire plan, **n** to return or **q** to cancel. Filters only affect the view.

After confirmation, the live view shows the current stage, progress, elapsed time and recent output. Long lines wrap as you resize the window. Enter your password directly at sudo prompts. The terminal returns automatically with a summary, backup location (when applicable) and log path. Failures include the exit code and recent errors.

Each interactive run creates a private log in `${XDG_STATE_HOME:-$HOME/.local/state}/kael-terminal/logs/`. Uninstall leaves these logs in place. Check them for local paths and third-party output before sharing. Previews and `--no-tui` do not create these logs.

Use `--tui` for read-only browsing, `--dry-run` for a text preview and `--no-tui` to execute directly. Update previews fetch upstream information and wait for confirmation before merging. Use `./update.sh --local --tui` to stay offline.

**Automation**　CI, non-interactive input or output, `TERM=dumb` and `KAEL_UI=plain` run directly by default. Use `--dry-run` for a preview. If the terminal is too small or curses is unavailable, the default interactive flow prints the plan and stops. Set `NO_COLOR=1` to disable colors.

**Search and pane progress**　Press `/` to filter by tool, path or action, Enter to confirm, and Esc to clear. Kael tmux tracks the selection within the filtered list. During installation, updates, removal and rollback, progress reflects stages and file counts, not elapsed time. Set `KAEL_PROGRESS=off` to disable reporting independently.

Other scripts can use the same interface from the repository root. This example reports 42% in the current tmux pane and clears the indicator when the subshell exits.

```sh
(
    . ./libexec/terminal.sh
    trap 'ui_progress clear' EXIT
    ui_progress 42
    sleep 1
)
```


### Component versions

These versions come from the repository's download manifest and build scripts. System repositories supply the APT package versions.

| Source | Components |
| --- | --- |
| Pinned downloads | Starship 1.26.0, Yazi and `ya` 26.9.1, ouch 0.8.3, Tudo 1.1.0, zoxide 0.10.0, fzf 0.75.0, eza 0.23.5, dust 1.2.6, btop 1.4.8, Atuin 18.24.3, bat 0.26.1, Glow 3.0.0, Node.js 22.23.5 with npm |
| Standalone CLI | Bootstrap and incremental updates use the [official Codex installer](https://chatgpt.com/codex/install.sh) to get the latest release. Uninstalling KaelTerminal keeps Codex |
| Local build | tmux from the bundled independent-borders source and Kael patch; Gitoui 0.5.5 and SSHub 0.22.3 from pinned sources and local patches |
| Desktop components | Tabby 1.0.238; Tabby has five pinned npm plugins and two local plugins, and Tabby uses the bundled fonts |

The installer checks the SHA-256 of download archives. See the [download manifest](libexec/releases.tsv) and [Tabby plugin lockfile](config/tabby/plugins/package-lock.json).

### Command browser

Run `kael` in a fresh Zsh or `./bin/kael` in the checkout. The Chinese-language browser matches the tmux accent `#b1e969`. Tabby Canvas paints a 24% grass-green tint behind active items and keeps text opaque. In color terminals at least 62 columns wide and 20 rows tall, the KAEL wordmark plays a 2.8-second dot-matrix adaptation of [TerminalTextEffects Burn](https://github.com/ChrisBuilds/terminaltexteffects/blob/main/terminaltexteffects/effects/effect_burn.py). Dots ignite independently on a 46×8 grid and share a foreground color within each terminal cell. Any key skips the intro and takes effect immediately. The embers fade through warm gold into a diagonal gradient from grass green through jade to deep green. True-color terminals use 25 shades. A narrow gold-white glint and a wider mint glow alternate directions every 3.6 seconds. Use `KAEL_NO_MOTION=1 kael` for a static gradient or `NO_COLOR=1 kael` for a static monochrome display.

| Action | Keys |
| --- | --- |
| Search names, examples, options and descriptions | `/` to type, `Enter` to confirm, `Ctrl+U` to reset, `Tab` to switch groups |
| Browse commands | Branches start collapsed. Space toggles a branch, `→` expands or enters it, and `←` collapses it or selects its parent. Run `kael tmux 快捷键` for the shortcut guide |
| Open the full entry | `Enter` to open or return, arrows or `j/k` to scroll, `PgUp/PgDn` to page, `Home/End` to jump |
| Select an example | Use `[` and `]` in details. Press `p` to exit and print the selected example without executing it |
| Read local help | On supported entries use `h` for help, `t` to filter subcommands and left/right to change topics |
| Find text in details or help | Press `/`, enter a term and confirm. Use `n/N` for the next or previous hit, `Esc` to return and `q` to quit |

The built-in guide covers project commands and common third-party options. Requesting local help invokes a fixed help command or local manual page. Language and availability depend on installed versions. Interactive programs such as Yazi and Tudo use built-in notes. The examples remain available without the tools.

```sh
kael gitoui
kael Linux        # Browse common Linux commands, options and examples
kael --list -- --headless
kael --json | jq '.[].examples[]'
kael --help-for 'git log'
kael --help-for 'codex exec'
```

### Custom shortcuts

Run `kael --keys`, press `F2` in the handbook, or search for `keymap` in the tmux palette. Existing installations can run `./install.sh --only shortcuts`. Tabby editing uses PyYAML. Python 3.10 also needs tomli for Yazi.

Use `Tab` to cycle through tables or press `6`–`9` for Tabby, Zsh, Neovim and Yazi. Press `0` to review changes. Search with `/`, confirm with `Enter`, then press `Enter` to record or `e` to type a key. Native examples include `Ctrl-Shift-K`, `^X^K`, `<leader>gg` and `g g`, respectively. Use `d` to unbind, `r` to reset one action, `R` to reset all, `s` to save and `q` to leave.

The 直达 group includes unbound slots for tmux prefix actions without direct keys. Press `D` (Shift+d) to open the group, search for `新建窗口`, press `Enter` twice, then `F6` and `s` to create windows with either `F6` or the original prefix plus `c`. Press `2` to edit the prefix table separately.

Saving updates the active tmux server, including its prefix, direct keys and copy tables. Other servers load the changes on startup. Restart the affected applications. Quit Tabby before editing to avoid overwriting settings on exit. Zsh and Neovim refresh their inventories at startup. Neovim lists global mappings registered at that point. Yazi combines the installed executable’s keymap preset with local mappings.

The handbook, `--list` and `--json` read `${XDG_CONFIG_HOME:-~/.config}/kael-terminal/shortcuts.json`. The editor keeps a `.before-kael-keys` backup before changing an existing native configuration file. The examples below use defaults.

## Shell and navigation

Zsh loads Kael's tool directory, completions, and history settings in interactive sessions. Starship shows the host, time, current directory, Git information, and modules for the current project's languages or tools. It reads local Git configuration to identify the current branch's GitHub or GitLab upstream. Open a checked-out project to try these commands and shortcuts. [Zsh configuration](config/zsh/terminal-tools.zsh) · [Starship configuration](config/starship/starship.toml) · [Git host helper](config/starship/git-host.py)

| Tool or plugin | How to use it | Kael settings |
| --- | --- | --- |
| Zsh completion | Type `ssh`, press `Tab` twice, then type to narrow the matches. A single match needs one `Tab` | The [Kael ZLE menu](config/zsh/completion.zsh) shows up to eight matches and hides previews in narrow panes. Other contexts retain standard Zsh completion |
| zsh-autosuggestions | Type the start of a command from your history and press `→` to accept the suggestion | Loads the APT-installed plugin |
| zsh-syntax-highlighting | Watch the colors as you type to identify quotes, flags, and command names | Loads after the other line editor plugins |
| Starship | Run `starship explain` to see the modules in the current prompt. Use `git branch -vv` to see tracking branches | Uses custom glyphs, Git status, and provider icons |
| Atuin | Press `Ctrl+R` and enter a search term. Press `Tab` to edit the selected command or `Enter` to run it | Saves history locally with automatic sync disabled. Use `atuin search 'git'` to search from the command line |
| fzf | Press `Ctrl+T` to insert a path, or run `rg --files config \| fzf` to pick a file from a list | Atuin handles `Ctrl+R`. The fzf `Alt+C` binding is disabled |
| zoxide | Visit a project with `cd`, then use `z kael-terminal` to jump back. Run `zi kael` to choose a match or `zoxide query -l` to list recorded directories | Initializes with Zsh and tracks directory visits |

### Completion menu

Press `Tab` twice after `ssh `, `git log --` or `adb -s `. Exact, prefix, substring and subsequence matches are ordered by relevance, recency and frequency. Try `ssag` for `ssh-agent` and `gco` for `git checkout`. Existing commands with these exact names take precedence. Inserting a match does not run the command. Tabby Canvas paints white text over a 24% teal tint fitted to the label.

| Inside the menu | Action |
| --- | --- |
| `Tab` / `Shift+Tab` or `↓` / `↑` | Navigate. Use `Home` / `End` for the first and last items or `PgUp` / `PgDn` for pages |
| `Enter`, `Esc` / `Backspace` / `Ctrl+G` | Insert or restore the original input |
| `Ctrl+Space` | Toggle marks. Insert in marking order for commands including `git add`, `git restore`, `cp`, `mv` and local `adb push` sources |
| `Ctrl+F`, `Ctrl+U` | Toggle fuzzy matching or clear the filter |
| `←` / `→`, `Ctrl+/` | Visit parent or child directories, or toggle the preview |
| Mouse wheel | Scroll the preview three lines at a time without changing the selection. Previews show up to 256 lines, with a 64 KiB limit for text files |
| `Ctrl+Y`, `Ctrl+R`, `?` | Copy, refresh cached results, or show shortcuts. Copy uses the system clipboard when available and also sets the ZLE cut buffer |

Below 40 columns the menu shows names only. Icons and descriptions appear at 40 columns, automatic previews at 70, and extra host, device and commit details at 100. Previews wait about 100 ms. Quoting, pipelines and mid-line edits retain native completion. Use `KAEL_COMPLETION=native zsh -l` for the multicolumn menu.

- **SSH** reads literal aliases and includes from `~/.ssh/config`, known hosts and system host names, without running `Match exec`. It supports `ssh user@` and `ssh -F`.
- **Git** shows file status for `add` and `restore`, upstream differences for `switch`, tags and paths for `checkout`, the latest 100 commits for `show` and stash entries for `stash apply`. All queries are local.
- **ADB** lists devices, shell commands, remote paths and file metadata. Queries time out after 1.2 seconds and cache results for two seconds. Slow queries watch for disconnects. Local `push` sources skip device queries. Recent absolute target directories are remembered by device within the shell. Native fallback is outside these limits.
- **Ranking and options** start with up to 300 recent Zsh history entries and update within the session. Directory ordering also uses zoxide. Common Git, ADB, SSH, Docker, tmux and kael options have offline Chinese descriptions.

Run `./install.sh --only completion` for a targeted update. Add `--headless` on servers. Restart Tabby and run `exec zsh -l` in existing tmux panes. Tabby now uses `Ctrl+Alt+Space` to toggle visibility, `Ctrl+Alt+F` for search and `Ctrl+Alt+R` for AgentDeck repair.

[Atuin usage guide](https://docs.atuin.sh/latest/guide/basic-usage/) · [Atuin configuration](config/atuin/config.toml)

## Finding and reading files

### Yazi file manager

In Zsh, run `y config`. Press `→` to enter the selected directory and `←` to go back up. Browse to your destination and press `q` to exit and change the shell to that directory. Press uppercase `Q` to exit and stay in your starting directory.

| Action | Key or command |
| --- | --- |
| Show help | `F1` or `~` |
| Open selected files | `Enter`. Use `O` to choose an opener. The edit action uses `VISUAL`, `EDITOR`, or Vim |
| Search filenames or contents | `s` calls fd and `S` calls ripgrep |
| Show hidden items and select files | `.` toggles hidden items and `Space` toggles selection of the current item |
| Copy, cut, and paste | `y`, `x`, and `p` |
| Create or rename | `a` creates a file. End the name with `/` to make a directory. Use `r` to rename |
| Manage upstream plugins | `ya pkg list` lists packages and `ya pkg --help` shows management commands |

The Kael theme applies tmux's green palette to the file list, key hints, inputs, completion, and other dialogs. Desktop deployment pairs the light and dark icon flavors with fonts that size file and popup icons to the same reference. Headless mode uses Yazi's original glyphs. [Openers, theme, and local plugin](config/yazi/) · [Yazi key guide](https://yazi-rs.github.io/docs/quick-start/)

Install the optional plugins with `ya pkg add yazi-rs/plugins:git yazi-rs/plugins:piper yazi-rs/plugins:toggle-pane MasouShizuka/projects ndtoan96/ouch`, then run `./install.sh` to apply their settings. Glow previews Markdown and bat previews CSV. Use `C` to create an archive with ouch, `T` to maximize or restore the preview, and `t p` to show or hide it. Use `t s` to save a project, `t l` to choose a project, or `t L` to restore the last one. [Yazi plugin settings](config/yazi/plugin-settings/)

Bootstrap installs ouch 0.8.3 along with Zsh completion and manual pages. Run `ouch compress file1 file2 archive.zip` to create an archive, `ouch decompress archive.zip` to extract it, or `ouch list archive.zip` to inspect it. Ouch has no separate user configuration file; the Yazi preview options and `C` binding are in the [plugin settings](config/yazi/plugin-settings/ouch/).

### SSHub remote file transfer

SSHub reads hosts from `~/.ssh/config` and provides local and remote panes for browsing and transferring files. Both `./bootstrap.sh` and `./bootstrap.sh --headless` build SSHub by default. To rebuild SSHub alone, install Rust/Cargo, `libdbus-1-dev`, `pkg-config`, `build-essential`, `patch`, `perl`, and `openssh-client`, then run `./vendor/sshub/build.sh`. The build checks the upstream archive's SHA-256, applies the Kael UI patch, and installs to Kael's command directory using locked dependencies. Desktop and headless deployments both install the default profile configuration and theme.

Run `sshub` and press `F6` to find a host or `2` to open SFTP. Select a host and press `Enter` to connect. Press `Tab` to switch panes, `←` or `→` to queue a file, and `c` to start the transfer. The Kael theme uses dark graphite-green surfaces and lime accents for the active tab, selected row, and focused pane. Animations, automatic pings, and startup update checks are disabled by default. [Build script](vendor/sshub/build.sh) · [Configuration and theme](config/sshub/) · [SSHub key guide](https://github.com/Petyok/SSHub/blob/v0.22.3/README.md#keybindings)

### Command reference

| Tool | Example | Purpose |
| --- | --- | --- |
| ls | `ll`, `la`, `l` | Show details, hidden items, or a columnar listing |
| eza | `lt`, `lgit`, `eza -al --git config` | View a two-level tree or a listing with Git status |
| tree | `tree -L 2 config` | Print a directory structure that is easy to copy or compare |
| fd / fdfind | `fd -e toml . config` | Find paths by name or extension. The installer exposes APT's `fdfind` as `fd` |
| ripgrep | `rg -n -g '*.toml' 'theme' config` | Search file contents by file type and display line numbers |
| bat | `bat --style=numbers bootstrap.sh` | Read syntax-highlighted text with line numbers. Press `q` if the pager is active |
| Glow | `glow README_en.md`, `glow -t .`, `glow -p README_en.md` | Render a Markdown file, browse a directory in the TUI, or read with a pager |
| jq | `jq '.dependencies \| keys' config/tabby/plugins/package.json` | Query JSON fields. This example lists the Tabby plugins |
| file | `file fonts/StarshipPromptIcons/StarshipPromptIcons-Regular.ttf` | Identify a file type |
| Chafa | `chafa --format=symbols /path/to/image.png` | Preview an image using terminal characters. Substitute a real path. The desktop installer supplies Chafa through APT |

With eza installed, `ls`, `eza`, `l`, `ll`, `la`, `lt` and `lgit` show file icons in the terminal and omit them from pipes and redirected output by default. Use `ls --icons=never` to hide icons or `command ls` for the system version. Native Zsh path completion also shows icons and inserts only the path. Use `lg` to launch Gitoui.

Tabby Canvas fits eza listing icons to the Yazi reference size. Keep the default two spaces (`EZA_ICON_SPACING=2`) for the full glyph. Restart Tabby after updating the fonts.

Glow uses automatic styling and wraps at 80 columns. Its TUI has mouse support and direct output has paging disabled by default. Run `glow config` to edit the user configuration. [Glow configuration](config/glow/glow.yml)

## tmux sessions

tmux manages windows and panes in a single terminal. Processes can keep running after you detach or close the client. `kael-tmux` starts the project build, reads the independent-borders configuration, and selects a socket based on the client. Run the first command from outside tmux.

```sh
kael-tmux new-session -A -s dev
kael-tmux list-sessions
kael-tmux attach-session -t dev
```

The first command creates or attaches to `dev`. Detach with `Ctrl+B`, then `d`. Use the remaining commands to list and resume sessions. Running `kael-tmux` without arguments outside tmux creates or attaches to `work`. Inside a Kael session, the launcher uses the current socket, so `kael-tmux list-windows` and `kael-tmux list-panes` operate on the active server.

Press `Ctrl+B`, then `Shift+O` to open the SessionX popup and fuzzy-search sessions with previews. The preview lists windows and panes for the current session, and recent output for other sessions. Press `Enter` to switch; type a new name and press `Enter` to create a session, or press `?` to toggle the preview. The plugin is pinned in [vendor/tmux-sessionx/](vendor/tmux-sessionx/) and deployed with the configuration, without TPM. Its appearance and shortcut are set in [tmux.conf](config/tmux/tmux.conf).

| Direct tmux shortcuts | Action |
| --- | --- |
| `Ctrl+W`, `Ctrl+S`, `Ctrl+A`, `Ctrl+D` | Split above, below, left or right in the current directory |
| `Alt+W`, `Alt+S`, `Alt+A`, `Alt+D` | Focus the pane above, below, left or right without wrapping |
| `Ctrl+Q` | Immediately close the focused pane. Unsaved work may be lost |

tmux handles these keys before the running application. Clear any matching shortcuts in older Tabby profiles.

| Press after `Ctrl+B` | Action |
| --- | --- |
| `c`, `n`, or `p` | Create a window, or switch to the next or previous one |
| `%` or `"` | Split to the right or below |
| Arrow keys | Switch panes |
| `z` | Zoom the current pane. Press again to restore the layout |
| Uppercase `F` | Toggle the current pane between floating and tiled |
| `[` | Enter copy mode. Scroll through history and press `q` to leave copy mode |
| `d` | Detach |
| `?` | Show the active key bindings |

### Kael Command Palette

Press `Ctrl+B`, then `Space` to open the bottom-right command palette immediately. The prefix guide and palette inherit the terminal background. Search with Chinese labels, tool names, or English keywords such as `layout` and `monitor`. Use the arrow keys to select, `Enter` to run, and `Esc` to cancel. The palette uses fzf and needs a workspace of at least 26 columns by 8 rows.

The palette uses the default tmux green accent `#b1e969`. Filter tools, monitors or panes with `Alt+1`, `Alt+2` or `Alt+3`. Reset with `Alt+0` or `Ctrl+U`. Move with `Tab` and `Shift+Tab`. Wide panels show groups, aliases and shortcuts, with a description of the selected action below.

The palette reuses tmux bindings for panes, windows, sessions, and copy mode. Cycle layouts with `Ctrl+B`, then `Alt+Space`, or search for `layout`. Yazi, Neovim, Gitoui, Codex, SSHub, btop, and Tudo open in a new window in the current pane’s directory.

### Pane borders, status line, and images

**Tabby pane canvases**　Tabby Canvas assigns each pane its own canvas by pane ID and places the status bar on a separate layer. The top title and bottom border together take one row, freeing one more row of text across the workspace. Vertically stacked panes still share a separator row. The font, line spacing and text grid stay the same. tmux manages sessions, splits and application terminal sizes. A clipped window, an older server or an incompatible layout uses the original renderer. To opt out, set `paneLayout: false` under `kaelEffects` and restart Tabby.

The tmux and Gitoui context menus, prefix guide and status previews preserve text and images outside the border. When a previous frame is unavailable after attaching or resizing, the menu uses the outer edges of its cells. To upgrade an existing desktop installation, run `./install.sh --only pane-layout --incremental` and rebuild with `vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"`. Fully quit and reopen Tabby. Start the new tmux server after the sessions on the old server finish normally.

Pause for 400 ms after pressing `Ctrl+B` to open a shortcut guide in the bottom-right corner of the workspace. It groups pane, window, and session shortcuts into columns and drops columns on narrow screens. Only the requesting client sees the guide. The status line stays visible and focus stays in the pane. Press the next key directly, `Esc` to cancel, or `?` for the actual bindings. Disable the guide with `kael-tmux set -gu @kael-prefix-hint`. Upgrades require rebuilding tmux and deploying the configuration. Existing servers gain the feature on their next start.

**Local borders and partial redraws**　After negotiation with the Kael tmux server, Tabby draws pulsing and travelling highlights locally at up to 60 fps and pauses them on hidden tabs. tmux still sends progress and short-lived alerts. Normal text updates reuse unchanged pane rows. A layout change, floating overlay, selection or theme change can trigger a full paint. In `kaelEffects`, use `partialRedraw: false` to opt out of this optimization or `paneMotion: false` for static local borders.

**Context menus**　Tabby draws tmux and Gitoui menus on dedicated canvases. The original application handles actions and shortcuts. Menus stay within the screen, show disabled entries in muted colours and support both pointer and keyboard selection. Tiled and floating panes share the same menu style. Long paths retain the current directory and omit parent components as needed. Menus, tmux pane viewports, status bar previews, resource monitors, the Codex session manager and the Gitoui repository panel share a tint and a 7px backdrop blur. Tint and blur stop at the inside edge of each pane border, leaving gaps and outer margins clear. They use `kaelEffects.menuOpacity` (default `0.65`, fully opaque at `1`). Labels, icons and shortcuts stay at full contrast. Use `kaelEffects.graphicalMenus: false` to opt out. A menu already open on attach or without a complete frame keeps its native appearance. Restart Tabby after changing settings.

**Rearrange panes by dragging their titles**　Left-drag the number or title of a tiled pane. Drop in the center of another pane in the same window to swap positions, or near an edge to move the pane to that side. A green outline shows where the pane will land. Blue indicates a swap and orange means there is too little space. The label shows the direction and pane numbers. Press `Esc` or drop back on the original pane to cancel. Drag a divider outside the title to resize. Tabby places the drop guide over the live pane so Yazi status lines, commit graphs and logs stay intact. Older servers keep the native preview. Window previews hide the cursor until the pointer leaves.

Tiled and floating panes have independent borders. Press `Ctrl+B`, then uppercase `F`, or choose Float from the context menu to center the pane at 80% of the workspace width and height. These dimensions include the frame, exclude the status bar and round down to whole cells. The pane remains movable and resizable. Right-click a pane to split, swap, mark, or move and resize floating panes. When more than one state applies to the active pane, the first matching row determines its base border color.

| Pane state | Border color | Trigger and effect |
| --- | --- | --- |
| Failed command | Coral `#ff746c` | The Starship prompt in Zsh receives a nonzero exit status in a Kael session. The entire border pulses in and out of focus until the next command starts |
| Marked | Orange `#ff9f43` | Select `Mark` from the pane's right-click menu. The entire border pulses in and out of focus |
| Interactive remote session | Pale pink `#ffe1ea` | Automatically detects SSH, ADB Shell, Mosh, or Dropbear. The entire border pulses while focused, and the glow moves clockwise when unfocused |
| Model training | Purple `#b69cff` | Detects foreground `torchrun`, `deepspeed`, supported Accelerate launches, and Python training scripts or modules such as `python -m project.train`. The entire border pulses while focused, and the glow moves clockwise when unfocused |
| Copy mode | Pale gold `#ebd99c` | Press `Ctrl+B`, then `[` to enter copy mode in the active pane |
| Synchronized input | Teal `#42d9c8` | The window has `synchronize-panes` enabled, so input goes to multiple panes |
| Foreground Neovim | Follows the Lualine mode section | The pane border and title use the current mode color in and out of focus. The active pane also passes its mode color to the bottom tmux status line |
| Regular local pane | Grass green `#b1e969`, muted mint `#2e3432` when unfocused | The active pane's entire border pulses by default |

You can mark multiple panes at once. Right-click a pane and choose `Mark` or `Unmark`, or press `Ctrl+B` then `m` to toggle the current pane. Press `Ctrl+B` then `M` to clear all marks on the tmux server. `Swap Marked` uses the most recently marked pane. If you unmark or close it, the previous remaining mark takes over.

Menus fill the border clockwise from the upper left. A bright tip shows the selection within the filtered results. Zsh completion uses mint green `#85e6bd`. The `kael` manual, command palette and page counters use teal `#42d9c8`. Selecting the second of two matches fills the border. Closing the menu or filtering out all matches restores the previous border. Tasks, transfers, command failures and marked panes take priority. In-place counters such as `Page 3/10` also work. Bare fractions, bare percentages and common resource usage readings do not trigger navigation.

When tmux detects transfer progress, the border fills clockwise in blue. The unfilled section matches the muted mint border of an unfocused pane (`#2e3432`). Run `kael-tmux task run -- cargo test` to show build or test status. Running tasks use sky blue `#7ccbff`, success briefly pulses mint green `#85e6bd`, and failure flashes coral `#ff746c` twice before pulsing even after the pane loses focus. Run `kael-tmux task clear` to clear the task status. `kael-tmux task warn` adds an amber `#f3b849` highlight along the top of an unfocused pane, which clears when the pane regains focus.

The bottom status line takes its accent from the active pane's base border. It shows the session, windows, prefix state, and current path, and reads local Git status, CPU, memory, disk, hostname, and time. The layout contracts in narrow terminals and shows a Codex or Claude icon when it recognizes the foreground process.

**Codex projects and sessions**　Click the Codex icon, use `Ctrl+B` followed by `Shift+A`, or search the palette for `Codex sessions`. The icon matches CPU and GPU. The number beside it counts foreground Codex panes on this server. `◆` signals pending confirmation, `▶` estimates running tasks including background work, and `✓` and `!` count threads with unread completions and failures or interruptions. Hover for 350 ms to preview activity. Canvas animates the icons and digits directly. Running tasks breathe softly, pending confirmations pulse faster, and new results brighten once.

The hover preview and workspace header show the current Codex account. ChatGPT logins show the full login email, plan and subscription end date when available. API key logins show only the login method. These details come from the local `$CODEX_HOME/auth.json` and may be stale. Credentials stored in a system keyring may appear as “账号未知” (unknown account).

The workspace shows the account beside `Codex Workspace`. Colored bars in the hover preview and workspace show remaining weekly capacity and local reset times. Plus accounts also show the five-hour window. The preview checks on hover and the workspace checks every five seconds. Both use the eight most recent local sessions for the latest Codex usage sample matching both the account and user. Data may lag. Missing or expired samples appear as `—`.

Click a dashboard count to filter, then click again or press `Esc` to clear. Today’s completions count distinct threads with a completed turn on the local calendar day. The context percentage under a task estimates context usage.

Wide layouts show projects, threads and details together. Drag column dividers to resize and scroll each column independently. Hover over a project for its path or over an ID for its copy affordance. Click to select, scroll to browse and double-click to open. Clicking a thread ID copies its full value to tmux and requests clipboard sync on terminals supporting OSC 52.

| Action | Default keys |
| --- | --- |
| Projects | `←` enters projects, `↑↓` selects, `→` returns to threads. `Space` collapses the project column and `o` changes its sort order |
| Groups | Click group headings or press `c` to fold the current group. Recent projects include up to six non-favorites ranked by visits and thread activity |
| Density | `b` switches between compact and two-line rows and saves the preference. Initially the layout adapts to available height |
| Markdown | Recent messages, notification details and focus mode render headings, emphasis, lists, tasks, quotes, links, code blocks and tables. Narrow columns wrap automatically. Links display their label and destination as text |
| Focus | `z` opens a full-width transcript. Scroll with arrows or page keys and return with `z` or `Esc` |
| Favorites | `v` or `p` pins a project or thread. Favorite projects include all their threads. `r` sets a local alias, blank resets it |
| Views | `Tab` cycles through all, live, locally archived, favorites, completed, notices and notification history. `g` groups by date |
| Search | `/` filters metadata. `s` followed by a query and Enter searches user and assistant messages in the background. `Esc` cancels or clears |
| Details | `d` expands or closes details. Scroll to read recent messages, model, effort, per-turn and cumulative time, context estimate and token usage |
| Open | `Enter` jumps to a pane, opens details for a background task, or runs `codex resume` in the original directory. `n` starts a new thread, `f` forks an identified thread with `codex fork` |
| Notifications | `i` toggles the inbox. `Shift+H` toggles history. Opening a thread marks its result read. `Shift+R` marks the selected entry read, `u` marks all read, `m` mutes or restores result alerts. Pending confirmations remain visible |
| Delete and restore | Press `x` or `Delete` in the project or thread column, or use the context menu. Confirm to move the selection to the panel trash. Press `Shift+T` to restore. Project deletion includes all current threads in that exact directory, including local archives and filtered results. Subdirectories and future threads are unaffected. Live threads and projects containing them are protected. Project files and original Codex records remain intact |
| Manage | `a` archives or restores offline threads. `q` quits. In `kael --keys`, press `Shift+X` to edit panel bindings, or `2` or `D` for prefix and direct bindings |

Right-click the status icon for workspace and notification shortcuts. Right-click a project, thread or notification, or press `F9`, to open its action menu. Copy a path, ID or resume command, open a terminal in the project directory, or organize threads. Use the mouse or arrow keys and Enter. Esc dismisses the menu.

The Canvas context meter uses a continuous square-ended gradient with warmer colors at 80% and 95%. Other renderers keep a two-tone line. Restart Tabby to load updated Canvas code. System reduced motion or `kaelEffects.statusMotion=false` disables status and workspace Canvas animations.

The browser reads local indexes, thread history and session logs under `$CODEX_HOME` (default `~/.codex`). Monitoring covers the current tmux server and recorded CLI and exec turns sharing that directory. Visible prompts indicate approvals. Delayed records and unmatched panes can affect counts. Unmatched panes show window and pane numbers. Context estimates use the most recent token usage and model context window. Missing values show `—`.

From the first sample, the inbox groups unread results by thread for 24 hours. History retains individual outcomes and detected approvals for 30 days, even after reading or muting. Approval prompts are recorded once per identified turn. Historical details use the original local turn messages when available. Notifications and preferences stay in `${XDG_STATE_HOME:-~/.local/state}/kael-terminal/codex-sessions.sqlite`. Search runs on demand without persisting message copies. Details may show private text. Disable hover previews with `kael-tmux set -g @kael-window-preview off`. Set `KAEL_REDUCED_MOTION=1` to disable the wordmark sweep. Restart Tabby after plugin updates to load the fading divider.

For an existing installation, run `./install.sh --only codex-sessions` and rebuild with `vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"`. Hover requires a newly started server. Load click and keyboard access on an older server with `kael-tmux source-file "${XDG_CONFIG_HOME:-$HOME/.config}/tmux/status.conf"`.

In Tabby Canvas, window labels expand and contract over 235 ms. The active tab follows the same Powerline contour as the session and Prefix badges. Small, tapered chevrons between inactive tabs fade as the highlight passes. A soft diagonal sheen occasionally crosses the full active label behind its text and icons. The session badge and icons interpolate to the active pane palette over 300 ms. The status line uses the terminal background except for the session, active window and Prefix segments. Tapered separators divide the resource fields. Changed digits in CPU, GPU, memory and disk usage roll upward on increases and downward on decreases, keeping the percent sign stationary.

The active window highlight stretches and slides for 320 ms. The Prefix badge expands and retracts in 165 ms. CPU and GPU pixel graphs update about once a second. One-, two- and three-digit percentages leave room for 20, 18 and 16 samples respectively, with one separating space and a fixed right edge. The GPU percentage uses the busiest device. No GPU reading means no GPU segment. Narrow terminals hide graphs first. Other renderers use Braille dot patterns.

Hover over an inactive window label for 350 ms to preview a text snapshot of its active pane. Move away or press a key to dismiss it. This requires mouse motion reporting. Disable previews with `kael-tmux set -g @kael-window-preview off`.

The breadcrumb trail highlights the repository root in the pane accent and shows the current directory in bold. Git counts use separate colours for conflicts `=`, deletions `−`, unstaged `!`, staged `+`, untracked `?`, ahead `⇡` and behind `⇣`. Narrow clients prioritise the branch and conflicts. Hover for 350 ms to see the directory path and entry counts or the upstream, Git counts and three latest commits. Tabby Canvas slides paths horizontally and rolls branch names vertically. The new previews require a server started with the updated tmux binary. Restart Tabby to load the animations.

Hover over CPU or GPU for 350 ms to see a grass-green preview of load history, capacity, temperature and power. Move away to dismiss. Load samples, core readings and memory bars use a blue-to-green-to-red percentage scale. Temperature uses its own 30–90°C colour scale for comparison. On multi-NVIDIA systems, the preview shows the busiest device alongside the status bar history. Use `kael-tmux set -g @kael-window-preview off` to disable window, directory, Git and resource previews.

Hover over `MEM` for memory, cache and swap usage or `DSK` for capacity and inode usage on the root filesystem (`/`). The gauge shows the one-minute load average. Hover to compare the 1, 5 and 15 minute averages. A full bar corresponds to the logical CPU count. Hover over the hostname for the local tmux user, kernel and uptime. The date and time share a local calendar with seconds, time zone and brackets around today.

Left-click `MEM` or `DSK` for a usage breakdown. The ranking and treemap share a selection. Tile area represents usage. Hover to brighten a tile temporarily. Click to keep it highlighted with a dot, or double-click to expand a program or directory. Restart Tabby after updating the plugin to load Canvas shading with lighter tile centers, darker edges and thicker usage bars. Click the grouped remainder to see small entries in the list. Press `Tab` to cycle through split, expanded map and list views. Panels under 15 rows show only the list. Percentages use the listed total, while bars compare each entry with the largest. Expand an executable name to see individual PIDs. On slower scans, memory shows an RSS estimate while it reads proportional set size (PSS). Entries without PSS keep the RSS label and may double-count shared pages. Disk scans start at / and count allocated blocks on one filesystem, including hidden entries. On Linux the installer builds a parallel scanner with up to four threads when an OpenMP-capable C compiler is available. Otherwise the panel uses GNU du. Hard links count once, under the first directory to reach them. Inaccessible paths and filesystem overhead can cause differences from partition usage.

Wide panels show executable paths or modification times. Rounded meters compare entries with the largest item, and the percentages use the listed total. The footer actions are clickable.

- **MEM** Expand a program, select one PID and press `x` for SIGTERM or `X` for SIGKILL. Type the PID and press `Enter` to confirm. Forced termination can lose unsaved work. Requires pidfd support and a verified process owned by the current user.
- **DSK** Select a file, directory or link and press `d` or `Delete`. Check the full path, type `YES` and press `Enter`. The panel uses `gio trash` and stops if trash is unavailable. Moving a link leaves its target intact. Trashed files still consume space.
- Press `Esc` to cancel. The right-click btop view puts CPU at the bottom when space permits to avoid empty frames during mouse input. MEM needs at least 80 columns and 24 rows inside the popup to include the process list.

Select with arrows or the wheel, press `Enter` or double-click to expand, `←` to return, `r` to resample and `q` or `Esc` to close. Use `.`, `~` or `/` for the pane directory, home or root. Right-click either status field for a private btop view. Press `i` to switch between disk I/O and capacity, and `q` to quit.

The CPU preview shows a numbered bar and percentage for each logical CPU, rotating pages every three seconds if needed. The detail panel uses the same heat scale for individual history samples and memory shares. Process CPU usage is relative to one core. The bar and colour saturate at 100%, while the numeric reading can exceed it. The panel keeps live readings at the top and adds a separate history for each logical CPU when space permits. In the CPU view, press `Tab` to collapse the cores and `s` to sort by CPU or resident memory. In the GPU view, use `←` and `→` to switch devices. Set `KAEL_REDUCED_MOTION=1` to disable the monitor sweep and value highlights.

**Moving and resizing popups**　In Git, CPU, GPU and Codex panels, drag the middle of the top border with the left mouse button to move the popup. Drag either side or the bottom to resize one dimension, or a corner to resize both. Press `Esc` to close Gitoui opened from the status bar.

Click a CPU or GPU graph or percentage, or search for `CPU` or `GPU` in the palette. The CPU view shows per-core load, memory, peak sensor temperature and processes using the system Python package `python3-psutil`, with package power from Linux powercap. The GPU view shows VRAM, temperature, power and visible NVIDIA compute or AMD DRM processes by device. The status graph prefers NVIDIA and falls back to AMD. Local readings refresh about once a second. A dash indicates unavailable data. Scroll with arrows or Page Up / Page Down and close with `q` or `Esc`.

Inactive windows show an amber dot for activity, salmon for a bell, mint for successful Kael tasks and red for failures. Task results come from `kael-tmux task run` or explicit `done` and `fail` events. Visiting the window clears its notification. Set `kaelEffects.statusMotion` to `false` and restart Tabby for native static status rendering.

Plain mode uses `kael-borders` and Tabby Sixel mode uses `kael-borders-sixel`. Outside tmux, set `KAEL_TMUX_MODE=plain|sixel` to override automatic selection. Use the same mode when reattaching.

Inside a session, run these commands to check image support and inspect the current panes. The first value should be `1`; Tabby should report `sixel`.

```sh
kael-tmux display-message -p '#{image_support} #{client_termfeatures} #{allow-passthrough}'
kael-tmux list-panes -F '#{pane_index} #{pane_title} #{pane_current_command}'
```

The base configuration enables the mouse, focus events, and a blinking underline cursor. The independent-borders configuration defines the floating-pane menu and the progress and glow settings. `status.conf` defines the status layout, and `status.py` collects its data. To disable the glow in the current window, run `kael-tmux set-window-option @pane-border-glow off`. [tmux configuration](config/tmux/) · [Custom source and patch guide](vendor/tmux/README.md)

Bootstrap builds tmux automatically. With system build dependencies installed, you can also rebuild it separately. Set `KAEL_BUILD_JOBS` to control the number of parallel jobs.

```sh
./vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"
kael-tmux -V
```

## Tabby desktop terminal

Run `tabby` to open the default `/usr/bin/zsh -l` profile. It uses xterm Canvas, the dark `Tabby Default` scheme, an underline cursor, and Sixel. The Kael font supplies color icons and glyphs used by tmux, Yazi, and Neovim. Liberation Mono renders ordinary characters when needed. Press `Ctrl+,` to open Settings. [Tabby configuration](config/tabby/config.yaml)

Drag files, images, or directories from your file manager into the target pane to insert their local absolute paths at the cursor. Multiple paths are separated by spaces in drop order. Paths with spaces or special characters are quoted. Dropping items does not press Enter or upload files. For existing desktop installations, run `./install.sh --only file-drop`, restart Tabby, and run `tmux source-file ~/.config/tmux/independent-borders.conf` inside existing tmux sessions.

**Click paths in Codex CLI output.** In Tabby, only local Kael tmux panes running Codex CLI in the foreground enable this feature. Hover over a path for a blue underline matching the Codex selection color and a hand pointer. Click a directory such as `~/Downloads/` to open the file manager, or `result.png` to launch the default image viewer. Other files open in a Neovim popup. Clicking `src/main.cpp:128` jumps to line 128. Close the popup with `:q`. Dragging retains text selection and Tabby handles web links as usual.

Path clicks work in tiled panes, bordered floating panes and tmux popups. Opening a file inside a popup adds one Neovim layer. Quit the editor to return to the original panel. Relative paths use the clicked pane’s working directory. Keep paths on one screen row and quote paths containing spaces with single quotes, double quotes or backticks. Hover matches the text pattern. Clicking checks existence. Shells, Neovim, Gitoui and the session browser keep their native mouse handling.

For existing desktop installations, run `./install.sh --only path-links` and `vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"`. Restart Tabby and start a new Kael tmux server. The updated plugin disables path clicks on older servers that lack foreground markers.

| Key | Action |
| --- | --- |
| `Ctrl+Shift+T` / `Ctrl+Shift+W` | Open or close a tab |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Switch to the next or previous tab |
| `Alt+1` through `Alt+0` | Select tabs 1 through 10 |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy or paste |
| `Ctrl+Alt+F` / `Ctrl+Shift+P` | Search terminal output or open the command selector |
| `Ctrl+Alt+Enter` | Maximize or restore the current Tabby pane |

Tabby Canvas enables a liquid cursor by default. The underline has square ends. One or two cells of movement produce a slight stretch. On line changes, longer moves and tmux pane switches, the cursor approaches its target quickly while a trail follows its shape and fades. Pane clipping resumes on arrival. Applications can request an underline, bar or block. Blinking uses a 1.8-second breathing cycle. Unfocused terminals, reduced motion, standalone alternate screens and detected Vim pane titles use the native cursor. Set `kaelEffects.liquidCursor` to `false` in `config.yaml` and restart Tabby to disable it.

Newly typed glyphs glow for 245 ms after they appear. IME text triggers the glow on commit. Pasting and input without echo do not trigger it. Line wraps and echoes delayed by more than 350 ms are skipped. Set `kaelEffects.typingGlow` to `false` and restart Tabby to disable it.

On Enter, the cursor contracts and expands, a highlight travels from right to left over the Starship information line above the command, and the old cursor fades out. Empty commands only pulse. The `clear` command keeps its falling text effect. Wrapped Starship headers are followed across visible lines. The command and autosuggestions stay unchanged. Other recognized shell prompts receive cursor feedback only. Set `kaelEffects.enterFeedback` to `false` and restart Tabby to disable it.

In Tabby Canvas, Neovim deletions such as `dd`, `2dd`, `dw`, `x` and visual deletes emit particles from visible character cells in their original colors. At most two bursts play at once. Speed, curl and lifetime vary with each burst. Only screen coordinates are sent. When tmux passthrough defaults to off and the pane has no override, Neovim temporarily enables visible-only passthrough for that pane and restores it on suspend or exit. Set `kaelEffects.deleteFall` to `false` to disable deletion animations.

Backspace, Delete, Ctrl+U, Ctrl+K and Ctrl+W turn visible strokes into particles in their original color. The particles drift right at varied speeds, curl slightly and fade away. This applies to same-line edits that reach the terminal and echo within 400 ms. Tabby shortcuts keep their existing bindings. Set `kaelEffects.deleteFall` to `false` and restart Tabby to disable it.

Pressing Ctrl+L or submitting a line ending in the word `clear` makes visible text fall in its original colors for up to 0.6 seconds. This covers the visible terminal in Tabby and only the focused pane in Kael tmux. It skips the animation when pane borders are unavailable on the alternate screen. After 120 seconds of inactivity, full-screen rain uses only the letters in `SPESBOTspesbot`, falling vertically at different speeds. Open the [local preview](examples/spesbot.html) in a browser and click to replay. Move the mouse or type to dismiss them. The first key still reaches the terminal. In `config.yaml`, set `kaelEffects.idleSeconds` to `0` to disable the screensaver or `kaelEffects.enabled` to `false` to disable clearing, the screensaver and pane effects. Restart Tabby after editing. Cursor trails have separate settings.

When Tabby first displays a Kael tmux session, including `tmux attach` and newly created sessions, a wave of flickering grass-green code symbols spreads from the center to all four corners over 800 ms, revealing the original text, titles, dividers and status bar. Type or click to skip. Window changes and redraws do not replay the animation. Set `attachReveal: false` under `kaelEffects` and restart Tabby to disable it.

When a new Kael tmux pane becomes active, a grass-green (`#b1e969`) ribbon sweeps from the divider. A white shimmer sweeps across the glyphs of the Starship path and branch name, leaving their original colors intact. Only the input caret is underlined. On two-line prompts, a faint 70 ms arc leads to the input line. The stroke settles into the cursor with a slight bounce. A local highlight spreads along the opposite edge before the border resumes breathing. The opening normally takes 460 ms, or 300 ms for another split within 650 ms. Small panes use fewer strands. For slow shells, the plugin waits up to 1.1 seconds to start the ribbon and writing together when text arrives. [Preview the ribbon and writing effect](examples/split-motion.html). Typing skips the effect. When the active pane closes, its text dissolves from left to right into grains of the original ink colors. The particles drift upward and right for 520 ms, clipped to the original pane interior. A 300 ms sweep lights the focused border section by section, skipping the title. The whole border flashes once over 200 ms, then starts a four-second breathing cycle at peak brightness. Only the moving edge rebounds on resize. Press `Ctrl+B`, then `z`, to expand a pane vertically along a curved silhouette (upward for side-by-side panes) over 380 ms. Restore follows the same path in reverse, including mid-animation. Text stays at native resolution and the cursor travels with it. The status bar stays outside the animation. Both tmux windows slide together by index over 320 ms. Switching back mid-slide reverses the transition from its current position. The status bar stays in place. All panes retain the same text contrast and saturation when focus changes. Typing or clicking interrupts a transition.

These effects use Tabby Canvas, Kael independent borders and the default status bar. Float and tile use the same 380 ms vertical curve as Zoom. Translucent canvases preserve alpha and show a single copy of the text and caret while keeping the status bar visible. Dragging, manual resizing and incomplete frames skip this transition. Set `kaelEffects.paneMotion` to `false` to disable the group. Restart Tabby after editing.

### Tabby plugins

Desktop Bootstrap installs the plugins below. Verify them under **Settings → Plugins**. Terminal decorators load with the tab. Restart Tabby after changing which plugins are enabled.

| Plugin | Purpose | How to use it |
| --- | --- | --- |
| `tabby-background` 2.2.4 | Background images and UI font | Add a background in the plugin settings. The repository starts with an empty background list and selects SauceCodePro Nerd Font for the UI |
| `tabby-cursor-trail` 0.2.1 | Cursor trail | Disabled by default. Enable under **Settings → Cursor trail** |
| `tabby-highlight` 3.0.0 | Keyword highlighting and text replacement | Review the highlight and replacement profiles in Settings. Test the output with `printf '%s\n' 'ERROR WARN INFO' '错误 警告 信息'` and select or adjust the profiles as needed |
| `tabby-sftp-plus` 3.2.1 | Dual-pane file management, uploads, downloads, bookmarks, and transfer logs in SSH tabs | The supplied configuration disables `sftp-plus`. Enable it, restart Tabby, connect over SSH, and open **SFTP+** from the tab toolbar |
| `tabby-windy-quick-commands` 2.1.4 | Save, find, and send reusable commands | Open the drawer with `Ctrl+P`. Try saving `git status --short` and sending it to the active terminal. Use `Ctrl+Alt+H` for shortcut hints |
| `tabby-sync-output` 1.0.0 | Batches DEC 2026 synchronized output to reduce cursor flicker during tmux redraws | Applies automatically. Run `kael-tmux` and switch panes to see it in use |
| `tabby-tmux-capsule-alignment` 1.0.0 | Positions Canvas underlines and renders status backgrounds, compact borders, thin lines, and cursor blinking | Applies automatically. The cursor keeps blinking during animated tmux border redraws |

The local plugin sources include the synchronized output adapter and frame buffer, plus Canvas modules for underlines, the status line, pane borders, and thin lines. `quick-cmds` is disabled, and Windy provides quick commands. The configuration also includes shortcuts for separately installed plugins. In AgentDeck, `Ctrl+L` focuses the list. With a compatible `tmuxPlugin`, use `Ctrl+Shift+[` or `Ctrl+Shift+]` to change windows. [Plugin manifest and local sources](config/tabby/plugins/) · [SFTP+ guide](https://github.com/10D24D/Tabby-SFTP-Plus/blob/main/README.en.md) · [Windy Quick Commands guide](https://github.com/windyy0/tabby-windy-quick-commands/blob/main/README.en.md)

## Editors

### Vim

Run `vim README_en.md` to open a file. The configuration enables line numbers, syntax highlighting, filetype indentation, incremental search, and smart case. Press `i` to edit, `Esc` to return to Normal mode, and enter `:wq` to save and quit. Enter `/tmux` to search and press `n` to repeat the search forward. Use `:q!` to discard unsaved edits and quit. [Vim configuration](config/vim/vimrc)

### Neovim and LazyVim

Put **Neovim 0.12+** with LuaJIT and **Tree-sitter CLI 0.26.1+** on your PATH. Initial plugin installation needs access to GitHub, and building parsers requires a C compiler.

```sh
nvim --version
tree-sitter --version
nvim .
```

In Neovim, run `:Lazy` to see plugin status, `:checkhealth` to inspect dependencies, and `:Mason` to see language tools. Run `:Lazy restore` to use the lockfile's versions. The project enables C/C++, Python, and mini.surround extras. It reuses `clangd`, `pyright-langserver`, `lua-language-server`, and `ruff` when available. Mason supplies missing tools. C/C++, Lua, and Python formatting use clang-format, StyLua, and Ruff respectively.

| Key or command | Action |
| --- | --- |
| `Space e` | Open the file tree at the project root |
| `Space Space` / `Space s g` | Find a file by name or search project contents |
| `gd` / `K` | Go to definition or show hover information with a language server attached |
| `Space c f` | Format the current file or selection |
| `Space g g` / `Space g G` | Open Gitoui from the Git root or the current working directory. Requires `gitoui` |
| `Space`, then pause | Show Which-key hints |

Kael customizes the Catppuccin Mocha palette and the glyphs and spacing in Lualine, Snacks, Blink, Which-key, and Bufferline. Lualine uses `#6cde6c` for Insert mode and `#5cd9aa` for Command-line mode. The `:` prompt border, title, icons and matching completion characters share that command-line accent. In tmux, Neovim shares the background color of the Lualine mode section as you change modes and clears it when you suspend or exit the editor. This also works when you open Neovim with `Ctrl+G` in Codex CLI. Existing custom LazyVim setups receive the status line extension, tmux color sync, glyph manifest, and Gitoui shortcuts. When an older Neovim starts through Kael's entry point, it uses `~/.vimrc`. A previously managed `init.vim` loads the Lua configuration through `kael-init.vim`. [Neovim configuration and lockfile](config/nvim/) · [Vim entry points](config/vim/) · [LazyVim key maps](https://www.lazyvim.org/keymaps)

| Configuration file | Purpose |
| --- | --- |
| `init.lua` and `lua/config/lazy.lua` | Check the Neovim version, then install and load lazy.nvim, LazyVim, and extras |
| `lua/config/options.lua` | Enables automatic formatting, hides the idle command line, and adds an existing Mason binary directory to `PATH` |
| `lua/plugins/appearance.lua` and `editor.lua` | Configure the theme, cursor animation, language servers, and formatters |
| `lua/plugins/markdown.lua` | Configure Markdown rendering, editing, table tools, and browser preview |
| `lua/plugins/kael-statusline.lua` and `lua/kael/statusline-icons.json` | Customize icon sizes and spacing and provide filetype glyphs for the status line and pickers |
| `lua/kael/tmux-statusline.lua` | Shares the current Lualine mode color with the containing tmux pane |
| `lua/plugins/gitoui.lua` and `lazy-lock.json` | Define the Gitoui launcher and shortcuts, and record plugin versions |

### LazyVim plugin reference

This table covers the direct entries in the [plugin lockfile](config/nvim/lazy-lock.json). Press `Space` sequences one key at a time in Normal mode. Language features depend on the current filetype and available tools.

| Plugin | Purpose | How to use it |
| --- | --- | --- |
| LazyVim | Editor defaults and language extras | Run `:LazyExtras` to view extras |
| lazy.nvim | Loads plugins and manages their versions | Use `:Lazy` to inspect plugins and `:Lazy restore` to match the lockfile |
| snacks.nvim | Dashboard, file tree, pickers, terminal, and utilities | Press `Space e` for the file tree or `Space s g` to search text |
| lualine.nvim | Mode, file, Git, and other status information | Read the bottom status line. Kael adds filetype glyphs and a clock |
| bufferline.nvim | Displays buffer tabs | Press `[b` or `]b` to switch buffers |
| catppuccin | Active Mocha theme | Run `:colorscheme catppuccin-mocha` |
| tokyonight.nvim | Alternate theme and an initial setup option | Run `:colorscheme tokyonight` |
| smear-cursor.nvim | Animates cursor movement | Move the cursor in Normal mode |
| which-key.nvim | Displays multi-key command hints | Press `Space` and pause |
| noice.nvim | Command-line UI and message history | Run `:Noice history` |
| nui.nvim | Popup components used by Noice and other plugins | See it in Noice's command line or popups |
| plenary.nvim | Shared Lua utility library | Inspect its installation in `:Lazy` |
| mini.icons | Icons for files, directories, and filetypes | See them in the file tree and file pickers |
| blink.cmp | Insert-mode completion | Type code to see suggestions or press `Ctrl+Space` to trigger completion |
| friendly-snippets | Filetype-specific snippets | Select a snippet in the completion menu |
| mini.ai | Extends Vim text objects | Use `viq` to select inside the nearest quotes |
| mini.pairs | Inserts matching brackets and quotes | Type `(` in Insert mode to see the matching `)` |
| mini.surround | Adds, removes, or replaces delimiters | Type `gsaiw"` to wrap a word in double quotes |
| ts-comments.nvim | Chooses comment syntax based on context | Use `gcc` to toggle a line comment |
| flash.nvim | Jumps to a match on screen | Press `s`, type the target, then press a hint letter |
| grug-far.nvim | Project search and replace | Press `Space s r` and review the matches before replacing |
| gitsigns.nvim | Marks Git changes in the gutter | Use `]h` and `[h` to jump to the next or previous hunk |
| trouble.nvim | Presents diagnostics and other lists | Press `Space x x` to open diagnostics |
| todo-comments.nvim | Highlights and finds TODO and FIXME comments | Press `Space s t` to open the TODO picker |
| persistence.nvim | Saves and restores editing sessions | Press `Space q s` to restore the current directory's session |
| md-render.nvim | Live Markdown preview in Neovim. Tabby images use Sixel and need FFmpeg and Chafa. Mermaid also needs `mmdc` | `Space m s` opens the preview on the right, `Ctrl+w c` closes it when focused, and `Space m v` switches the current window between source and preview |
| markdown.nvim | Edits lists and tasks and navigates by heading | `Space m n` adds a list item, `Space m x` toggles a task, and `Space m o` opens the outline |
| mkdnflow.nvim | Edits tables and follows notebook links | `Space m t f` formats the table, `Space m t r` adds a row, `Space m t c` adds a column, and `Space m l` follows a notebook link |
| markdown-preview.nvim | Shows a live Markdown preview in the browser | `Space m p` toggles preview. Installing preview dependencies requires Node.js and npm |
| nvim-treesitter | Parses syntax trees | Run `:TSInstall lua` to install the Lua parser |
| nvim-treesitter-textobjects | Uses syntax trees to navigate code structures | With a parser installed, press `]f` to jump to the start of the next function |
| nvim-ts-autotag | Closes tags and keeps tag names in sync | Type `<div>` in a supported filetype to see the closing tag |
| nvim-lspconfig | Configures language servers | Open a source file and run `:checkhealth vim.lsp` |
| mason.nvim | Manages language tools | Run `:Mason` to see tools and installation status |
| mason-lspconfig.nvim | Connects Mason-installed language servers to Neovim | Check the server in `:Mason`, then confirm attachment through LSP health checks |
| clangd_extensions.nvim | Adds clangd features | With clangd attached, run `:ClangdSwitchSourceHeader` to switch between source and header files |
| lazydev.nvim | Supplies Neovim API type information for Lua | Type `vim.api.` in a Lua configuration to see completion |
| venv-selector.nvim | Switches Python virtual environments | Open a Python file and run `:VenvSelect` |
| conform.nvim | Runs formatters | Use `:ConformInfo` to see the formatters for the current file |
| nvim-lint | Runs external linters and reports diagnostics | Edit a supported file and press `Space c d` to inspect line diagnostics |

The Markdown split uses local KaTeX for formulas. It supports `$...$`, `\(...\)`, `$$...$$`, `\[...\]`, `math` fences, and LaTeX environments such as `equation`, `align`, and `gather`. Formula images use Neovim's graphics channel. The renderer uses KaTeX and Puppeteer from the local Mermaid CLI installation.

## Git and Gitoui

### Git workflow

Run these commands from the repository root to inspect the worktree, unstaged changes, staged changes, and commit history. `git-local` always runs Git from the Kael repository and supports an existing `.git-kael` metadata directory.

```sh
git status --short
git diff
git diff --cached
git log --oneline --graph --decorate -15
./git-local status --short
```

After editing, use `git add -- README.md README_en.md` to stage the two manuals, review the staged changes with `git diff --cached`, and save the commit with `git commit -m "docs: update the manual"`. Choose the files that belong to your change. [Repository Git entry point](git-local)

### Install and use Gitoui

Gitoui is a Git TUI for browsing branches and commit graphs, comparing changes, and resolving conflicts. The configuration selects the `kael-tmux` theme, automatic graph rendering, enhanced side-by-side diffs, and a three-pane conflict view. Bootstrap builds version 0.5.5 by default. After installation, run:

```sh
gitoui --version
gitoui --graph-renderer ascii -n 100
```

The build installs to `${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/gitoui`. Kael Zsh prioritizes this patched binary; use `type -a gitoui` to check the resolved path. The configuration disables Gitoui's automatic update check because upstream updates install a binary without the local patches. Run `./vendor/gitoui/build.sh` to rebuild Gitoui alone. Use `gitoui --graph-renderer sixel` in Tabby; the default `auto` selects the suitable renderer. The LazyVim shortcuts select the image renderer from tmux's client capabilities and open a separate window. Other sessions use a Snacks terminal with a text graph.

| Task | Action |
| --- | --- |
| Review a commit | Select a commit with the arrow keys and press `Enter`. Select a file and press `Enter` again to see its diff |
| Browse branches and search commits | Press `Tab` for the references panel or `f` to search |
| Inspect and stage changes | Press `Enter` on the top row for uncommitted changes. Use the arrow keys to browse, `a` to stage a file, and `u` to unstage it from the Staged panel |
| Write a commit message | Review staged files, then press `w` to open the message editor and `Ctrl+Enter` or `Ctrl+S` to commit |
| Get help or go back | Press `?` for active shortcuts, `Esc` to go back, and `q` to quit from the main view |

The build checks the Gitoui 0.5.5 archive, uses locked Cargo dependencies, and applies local patches. `sixel-node-aspect` adjusts node proportions, `tabby-sixel-and-smooth-graph` adjusts Sixel sizing and smooth edges for Tabby, `terminal-graph-antialiasing` smooths drawing edges, `compact-footer` shortens the footer, and `utf8-dialog-input` fixes UTF-8 cursor handling in tag names and other dialog inputs. [Gitoui configuration](config/gitoui/) · [Build script and patches](vendor/gitoui/)

### Kael commit workspace

The main list uses two rows for the path, position, working-tree summary and column titles. The wordmark yields to the path on narrow terminals. The list, sidebars and popups inherit the terminal background. Selected rows and diff blocks retain local fills. The selection arrow keeps the original marker color. Tabby Canvas renders heavier reference and commit icons.

Press `Ctrl+P` to open the context-sensitive palette. Search in Chinese or English, select with arrows and press `Enter`. Use `Ctrl+U` to clear and `Esc` to close. Active input fields and the integrated terminal keep their bindings. The five most recently used commands appear first in this workspace. Reset, branch deletion and force-enabled branch pushes require a second decision after the normal dialog. Check the target and press `Y` to proceed or `N` or `Esc` to cancel.

| Key or action | Effect |
| --- | --- |
| `F2` / `F3` | Toggle references and inspector. Three columns appear at 180 columns, the graph and inspector at 130–179, and the graph alone on narrower terminals |
| `F4` / `F5` | Focus or restore the graph / open a floating inspector. Drag an inner divider to resize and double-click to reset |
| `F6` | Browse by date, expand same-day linear runs and jump to a commit with `Enter` |
| `F7` | Focus on the selected commit’s first-parent chain. Use `Tab` for all ancestors, `Enter` to jump, `F5` to inspect, and `d` for a diff |
| `F9` | Search loaded commits with filters such as `author:Kael type:fix since:30d branch:main path:"src/demo file.py"` or `is:merge`, `is:tag`, `is:pushed`, `is:unpushed`. Press `Enter` to run or jump, `/` to edit, and `Ctrl+S` / `Ctrl+R` to save or cycle queries for this session |
| `F10` | Use `Tab` and `Shift+Tab` for branches, HEAD reflog, stashes and worktrees. Use `/` to filter, `r` to refresh and `Space` to pin branches for this session |
| `Alt+←` / `Alt+→` | Navigate up to 128 recent locations in the list, details, commit file diffs, history and blame |
| `F5` then `T` / `H` / `B` | Browse changed files as a tree, follow file history from HEAD or blame the selected version. In file history, `v` previews text up to 2 MiB, `b` opens blame and `Space` on two entries compares them |
| `F8` | Inspect 90 days of local history, daily activity and added/deleted lines. Use left/right for file churn, author counts and last commit dates. Language shares count tracked files by extension |
| `/` or `f` | Search commits. Click an author for their history or a SHA to copy the full hash |
| Author history | View activity by email across loaded commits. Press `H` or click the range label to switch between the last 30 days and all history. Use `←` / `→` to page through weeks and hover over a square to see the daily total and highlight the weekday. On wider screens, hover over a bar for that weekday’s commits and active days. Search and merge filters affect only the list. Graph lines can span filtered commits. Press `/` to search titles or SHAs, `Tab` to toggle merges, `Enter` to jump, or `F5` to jump and inspect. During search, `Esc` clears the query. Press it again to close |
| Commit list rail | Green marks the selection and gold marks search hits. Hover for HEAD, tags, merges and a target preview when space allows. Click to jump or drag to either end of the history |
| Commit list mouse controls | Click to select or double-click to compare with the first parent. Right-click a commit, branch or tag for actions, including in the References pane. Each side of `topic\|origin` targets the local or remote branch. Click or use ↑↓ and Enter to choose. Esc or a click outside closes the menu. Tags push to `origin` |
| Click the coloured Diff rail | Jump to changes. Green, red, amber and purple mark additions, deletions, mixed changes and conflicts. Ctrl-drag inside code to omit the gutter and adjacent pane |
| `Tab` | Toggle Diff layouts. In the combined working-tree diff, focus hunks with left/right and press `Enter` to stage or unstage them. This changes the Git index |

Author History opens at up to 124 columns by 36 rows. Press `F4` to maximize or restore it. Outside search, use `+` / `-` to resize or `0` to reset. Dragging the lower-right `◢` also resizes the panel around its center.

Git tags use the graph color of their target commit. Author History omits branch names and places Git tags and commit types directly before each subject. Missing badges take no space. References uses the same local branch and tag icons. Remote branches show a GitHub or GitLab outline based on the configured fetch URL, with a cloud for unknown hosts.

In Tabby Canvas, branch and tag badges before the commit subject show a colored icon and a name on the original row background. The current branch has a matching outline and bold text. Badges share the height and vertical padding of `FEAT` and other commit types. Long names truncate inside the badge.

The commit list and Author History show rounded badges for `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `chore` and `ui`. Scopes and `!` remain visible. The selected badge uses a brighter fill.

Graph markers distinguish HEAD, selection, merges, tags and working changes. Selection draws a ring around the commit (`◎` in text mode) and keeps the line width unchanged. Lines, nodes and commit messages on other branches appear dimmer. Publication hints use local tracking refs. `↑ local` indicates local-only reachability, `● remote` means reachable from a remote-tracking ref and `unknown` means undetermined. Each set is capped at 50,000 revisions. Refresh local stats from the palette. Analytics do not fetch. The editor opens the working-tree copy of a file.

Run `KAEL_REDUCED_MOTION=1 gitoui` to reduce animation or `KAEL_GITOUI_CLASSIC=1 gitoui` for the original list layout. Rebuild with `./vendor/gitoui/build.sh` after changing [workspace modules](vendor/gitoui/kael/) or the [integration patch](vendor/gitoui/kael-workspace.patch). Run `python3 tests/gitoui-interaction.py "$(command -v gitoui)"` to check interactions in a temporary repository and tmux server.

## Codex CLI

Codex CLI works on coding tasks in the current directory. Sign in on first use and start a session in the repository.

```sh
codex --version
codex login
codex login status
codex
```

Try “List this repository's installation entry points and explain how desktop and headless installation differ.” Later, run `codex resume` to choose a saved session or `codex resume --last` to continue the most recent session for the current directory. To attach a local image, run `codex -i /path/to/image.png` with the actual path.

| Integration | Purpose and usage |
| --- | --- |
| Codex configuration | Deploys to `${CODEX_HOME:-$HOME/.codex}/config.toml`. The sidebar defaults to 49% width. It selects the Ada theme, `gpt-6.2-sol`, and `xhigh` reasoning. Model availability depends on the signed-in account |
| Ada status line provider | The background follows the terminal. A Python MCP provider displays model and reasoning details, available weekly quota and context, and Git changes. A gold gradient and bold digits highlight the model version. Tabby Canvas draws rounded meters with bright tips and rolls changed digits over 300 ms. Reduced motion updates the digits instantly |
| Tabby Canvas interface | With the dark Ada theme, the composer, menus and options use the terminal background. Previous prompts use a black background at 20% opacity. In-session approval panels use 15%. A thin line runs below the composer. Selected rows use translucent blue and active tabs have an underline. Restart Tabby after updating the plugin |
| Launcher | KaelTerminal’s Zsh prefers `~/.local/bin/codex`. Reopen the terminal or run `exec zsh -l`, then check `command -v codex` and `codex --version` |

[Codex configuration and status line](config/codex/)

### Codex images and session recovery

In a Tabby `kael-borders-sixel` pane, Zsh aliases `codex` to `codex-sixel`. The launcher checks cell dimensions and Sixel support, then replaces itself with the official CLI. Run `codex-sixel --check` to display red and green test bars. Other terminals, noninteractive commands and `--no-alt-screen` use the regular CLI. Use `command codex` to bypass the alias.

Click a Sixel image in Codex to open the original in your default viewer. Tabby reads up to 12 recent unarchived local Codex conversations and compares up to 48 files by aspect ratio and image content. Matching is approximate. An uncertain match, timeout or viewer failure falls back to a private PNG preview scheduled for cleanup after ten minutes. Click a text path to select an exact file.

`codex resume --last`, `codex resume <UUID>` and the session panel check for an active writer. If its foreground process belongs to a pane on the same tmux server, Kael switches to that pane. The official CLI handles shared daemon locks. During an active task, press `Ctrl+C` and select `Run in background` when the CLI offers it. The launcher leaves `tui.alternate_screen` unchanged.

Desktop bootstrap installs `python3-pil`. On an existing Kael desktop installation, run the following commands and restart Tabby with a new Zsh session. Preview fallback works without Pillow.

```sh
./install.sh --only codex-sessions
./install.sh --only path-links
```

## Tasks and notes

### Tudo

Tudo provides multiple task lists and a separate Markdown notebook. Bootstrap downloads and checks the official 1.1.0 binary by default and installs it to Kael's `bin/tudo`. If an existing configuration uses the `kael-tmux` theme, Bootstrap backs it up and changes the theme to the supported `catppuccin-mocha`. `./install.sh rollback` can restore the old configuration; that theme requires the patched build. Choose a local data directory on first launch.

```sh
tudo --version
tudo
```

| Key | Action |
| --- | --- |
| `1` / `2` | Switch between the Tasks and Notes tabs |
| `Tab` and arrow keys | Switch panes and select items |
| `a` and `Space` | Add a task or toggle completion in the Tasks tab |
| `n` and `Ctrl+S` | Edit and save a task remark. In Notes, press `Enter` to edit the selected note |
| `/` | Search items |
| `T` and `S` | Choose a theme or view application settings and data paths |
| `?` and `q` | Show help for the active tab or quit |

The official binary does not include the repository's Kael theme or cursor patches. To use those changes, build with Rust and Cargo **1.95+** using `./vendor/tudo/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tudo"`, then run `TUDO_THEME=kael-tmux tudo`. Running Bootstrap again restores the official binary. Tudo stores lists as JSON and notes as Markdown. Press `S` to find the configuration and storage paths. [Build script and patches](vendor/tudo/) · [Tudo usage guide](https://github.com/jolleyDesign/tudo)

## System tools and runtimes

| Tool | Example | Purpose |
| --- | --- | --- |
| btop | Run `btop`, press `Esc` for the menu, and `q` to quit | Monitor CPU, memory, network, disks, and processes. Kael enables the mouse, process tree, synchronized updates, and a two-second refresh interval |
| dust | `dust -d 2 .` | Rank disk usage in the current directory and locate large paths |
| Node.js / npm | `node --version`, `npm --version` | JavaScript runtime and package manager. Bootstrap restores Tabby plugin dependencies with `npm ci` |
| Python | `python3 --version` | Runs deployment, status line, and glyph scripts |
| Conda | `conda env list`, `conda activate base`, `conda deactivate` | Manage an existing Anaconda setup. Zsh initializes it if `~/anaconda3/bin/conda` is available |
| Fontconfig | `fc-match 'Kael Starship Prompt Icons'`, `fc-cache -f` | Check what font will be used and refresh the font cache |
| Xclip / wl-clipboard | `xclip -selection clipboard -o`, `wl-paste` | Read the clipboard on X11 or Wayland. Supplied by desktop installation |
| ncurses / terminfo | `tic -V`, `infocmp xterm-256color` | Inspect terminal capabilities |

### Startup and status refresh

Kael respects Conda's automatic activation by default. To activate environments on demand, add `export KAEL_CONDA_INIT=lazy` before the managed Kael block in `~/.zshrc`. A new shell still inherits an active environment. Otherwise run `conda activate base` or specify another environment name.

Zsh caches tool initialization scripts and the OS icon in `$XDG_CACHE_HOME/kael-terminal` (default `~/.cache/kael-terminal`). A local tmux worker starts on demand and exits after 15 idle seconds. Panes share samples, so CPU and GPU readings may appear one refresh later. Slow repositories cache Git status for up to five seconds. Hover details still query Git directly.

System dependencies also include APT, CA certificates and curl, tar/unzip/xz, checksum utilities, a C compiler, Autoconf, Automake, Bison, pkg-config, patch, and the development packages for libevent, ncurses, zlib, and libpng. Check the environment with `cc --version`, `pkg-config --modversion libevent`, or `./bootstrap.sh --dry-run`. [btop configuration](config/btop/btop.conf) · [System dependency list](bootstrap.sh)

## Configuration and maintenance

### Configuration locations

The table uses default paths. Deployment recognizes `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, and `XDG_CACHE_HOME`. The Zsh entry point follows `ZDOTDIR`; Codex and Tabby can use `CODEX_HOME`, `TABBY_CONFIG_DIRECTORY`. The Atuin path uses `ATUIN_CONFIG_DIR` before `ATUIN_HOME`.

| Component | Repository source | Default deployment location |
| --- | --- | --- |
| Zsh | [config/zsh/](config/zsh/) | `~/.zshrc` sources `~/.config/kael-terminal/terminal-tools.zsh`. Put personal settings in `local.zsh` beside it |
| Starship / Atuin | [starship](config/starship/) · [atuin](config/atuin/) | `~/.config/starship.toml`, `~/.config/starship/git-host.py`, `~/.atuin/config.toml` |
| tmux | [config/tmux/](config/tmux/) · [Launcher](bin/kael-tmux) | `~/.tmux.conf`, `~/.config/tmux/`, `~/.local/share/kael-terminal/bin/kael-tmux` |
| Tabby | [config/tabby/](config/tabby/) | `~/.config/tabby/config.yaml` and `~/.config/tabby/plugins/`, including plugin links |
| Vim / Neovim | [vim](config/vim/) · [nvim](config/nvim/) | `~/.vimrc`, `~/.config/nvim/` |
| Yazi / Glow / btop | [yazi](config/yazi/) · [glow](config/glow/) · [btop](config/btop/) | Each application's directory under `~/.config/` |
| ouch | [Download manifest](libexec/releases.tsv) · [Yazi plugin settings](config/yazi/plugin-settings/ouch/) | `~/.local/share/kael-terminal/bin/ouch`, with completion and manuals under `share/` in the same Kael data directory |
| Codex | [config/codex/](config/codex/) | `~/.codex/config.toml`, `~/.codex/statusline/ada-usage-statusline/statusline.py` |
| Gitoui | [config/gitoui/](config/gitoui/) | `~/.config/gitoui/` |
| SSHub | [config/sshub/](config/sshub/) | `~/.local/share/sshub/profiles/default/`. Set `SSHUB_CONFIG_DIR` to choose the configuration directory |
| Fonts | [fonts/](fonts/) | `~/.local/share/fonts/kael-terminal/`, populated by desktop deployment |
| Installation and backups | [bootstrap.sh](bootstrap.sh) · [install.sh](install.sh) · [deploy.py](libexec/deploy.py) | `~/.local/share/kael-terminal/{bin,opt}`, `~/.cache/kael-terminal/downloads/`, `~/.local/state/kael-terminal/backups/` |

### Fonts and glyph generation

Desktop deployment ships ready-to-use fonts. **Kael Starship Prompt Icons** includes tool logos, lightning glyphs, and symbols for tmux, Yazi, and Neovim. The standard text font fallback renders the warning symbol `⚠️`; Liberation Mono itself does not contain that glyph. **SauceCodePro Nerd Font Mono** supplies regular and bold monospace glyphs and serves as a source for glyph scripts. **Liberation Mono** is Tabby's fallback for ordinary text.

To change glyphs, use Python 3.11 or later and install the dependency in a virtual environment with `python -m pip install fonttools`. For generators that modify repository fonts, check the results with `git status --short`, redeploy the fonts, and relaunch the terminal.

| Script | Usage | Output |
| --- | --- | --- |
| [build-terminal-icons.py](libexec/build-terminal-icons.py) | `python3 libexec/build-terminal-icons.py /tmp/kael-font-preview` | Writes regular and bold fonts with added lightning glyphs; the standard text font fallback renders the warning symbol |
| [size-starship-monochrome-icons.py](libexec/size-starship-monochrome-icons.py) | `python3 libexec/size-starship-monochrome-icons.py` | Sizes monochrome glyphs against a reference and updates the repository fonts |
| [build-yazi-icons.py](libexec/build-yazi-icons.py) | `python3 libexec/build-yazi-icons.py /path/to/yazi/yazi-config/preset` | Builds the fonts, light and dark icon flavors, and Lua aliases from Yazi's presets |
| [build-nvim-statusline-icons.py](libexec/build-nvim-statusline-icons.py) | Run `python3 libexec/build-nvim-statusline-icons.py` after installing Neovim and the LazyVim plugins. Use `--help` to see how to specify plugin paths | Reads mini.icons and Which-key, then updates the repository fonts and Neovim glyph manifest |

The [Starship icon manifest](config/starship/icon-sources.json) records the sources, code points, and checksums.

### Update, check, and roll back

Run [update.sh](update.sh) in the original clone. If the script is missing, run `git pull --ff-only` once. For each subsequent release, run `./update.sh`.

```sh
./update.sh --dry-run
./update.sh
```

The updater fetches the current branch’s upstream and accepts fast-forwards only. Preview fetches Git objects and checks the incoming release in a temporary directory, leaving the checkout and installed files untouched. A dirty tree or diverged branch stops synchronization. Use `./update.sh --local` after pulling manually or to test local changes. Add `--config-only` to skip tools.

Updates reuse the last deployment mode. Override it with `--terminal=tabby` or `--headless`. Configuration-only installations keep updating just configuration. Full installations reuse cached releases and rebuild tmux, Gitoui and SSHub independently when their build inputs change. Older installations may need a one-time rebuild to establish fingerprints. Incremental updates skip APT and the system Tabby package.

Updates check running `kael-borders` and `kael-borders-sixel` servers even when all files are current. The updater fills in missing MEM and DSK click bindings and preview settings for memory, disk, load, host and clock. It keeps existing bindings and the preview toggle. If local changes prevent activation, merge the reported files and run `./update.sh --local` again.

New click bindings work immediately on the previous server version. If the updater reports an old server, save your work and let all its sessions finish before starting it again. Reattaching keeps the old hover code. Configuration-only users can rebuild with `vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"`. Restart Tabby to load the gradient and progress bar renderer.

1. Review files marked “保留本地修改”. The updater compares file fingerprints with the last deployment, preserving local edits and deletions. Merge upstream changes to those files manually. Older installations recover fingerprints from backup journals. Rollback covers configuration, fonts, links and deployment records. The checkout and binary versions stay in place.
2. Check with `./install.sh doctor`, then reopen the application or run `exec zsh -l` to load the new shell configuration. Existing tmux sessions can reload with `kael-tmux source-file "${XDG_CONFIG_HOME:-$HOME/.config}/tmux/independent-borders.conf"` from inside the session. A rebuilt tmux binary is used when a new server process starts.
3. To undo a deployment, run `./install.sh rollback --dry-run` and review its output, then run `./install.sh rollback`. It uses the latest unrestored backup to restore or remove affected files, fonts, and links. System packages and application data are managed independently. If you edited deployed files afterward, save those edits before using `./install.sh rollback --force`.

### Uninstall

Run `./uninstall.sh --dry-run` in the checkout to preview, then `./uninstall.sh` to uninstall. Active deployment journals identify original files to restore and managed additions to remove. Full installs also remove private tools and download caches. Local edits, backups, account data, system packages and the checkout remain. In an edited `.zshrc`, only an exact Kael block is removed. Reopen the terminal afterward.

### Troubleshooting

| Symptom | What to check |
| --- | --- |
| A new command is missing | Use `./install.sh doctor` to check installation paths, run `exec zsh -l`, then confirm with `command -v TOOL`. Check the Neovim version separately |
| A tmux session is missing | Run `kael-tmux list-sessions` from the client used to start it, or select the original `KAEL_TMUX_MODE` from outside tmux. Use `KAEL_TMUX_BIN` to select a compatible build |
| Glyphs are missing or borders are misaligned | Run `fc-match 'Kael Starship Prompt Icons'`. In Tabby, check xterm Canvas and the border plugin. Restart the terminal after changing these settings |
| Gitoui image rendering is unavailable | Check `#{image_support}` and `#{client_termfeatures}` in tmux. Tabby should report `sixel`. Gitoui supports `--graph-renderer ascii` for a text graph |
| LazyVim or a language feature is missing | Check `nvim --version`, `tree-sitter --version`, `:Lazy`, `:checkhealth`, and `:Mason`. Review the deployment preview if you already have a custom Neovim configuration |
| A third-party Tabby plugin is missing | Quit Tabby and run desktop `./bootstrap.sh`. Then use `./install.sh doctor` to check links and plugin files |
| A TUI misses a key combination | Open Tabby's **Settings → Hotkeys** to check for conflicts. Tabby uses `Ctrl+Alt+Space` to toggle visibility and tmux uses `Ctrl+S` to split below. Change the conflicting binding and try again |
| A download fails verification | Confirm the network, URL, architecture, and expected SHA-256 in the manifest and retry. The installer reuses verified cache entries |

## License

Project code and configuration are released under the MIT license. Bundled third-party components retain their own licenses. [MIT license](LICENSE) · [tmux license](vendor/tmux/COPYING) · [SauceCodePro Nerd Font license](fonts/SauceCodeProNF/LICENSE.txt) · [Icon sources](config/starship/icon-sources.json)
