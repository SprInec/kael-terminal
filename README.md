<div align="center">

# kael-terminal

**简体中文** · [English](README_en.md)

[![MIT 许可证](https://img.shields.io/badge/License-MIT-26734D?style=flat-square)](LICENSE)
[![支持 Ubuntu 和 Debian](https://img.shields.io/badge/Linux-Ubuntu%20%2B%20Debian-355E8D?style=flat-square)](#系统要求)
[![支持 x86_64 和 aarch64](https://img.shields.io/badge/Arch-x86__64%20%2B%20aarch64-635B9A?style=flat-square)](#系统要求)

适用于 Ubuntu 和 Debian 的终端工作环境。用 Zsh 和 Starship 导航项目，在定制 tmux 中保留会话，通过 Yazi、Vim、Neovim 和 Gitoui 浏览文件、编辑代码与审查提交。桌面使用 Tabby 的 Sixel 图像协议，服务器可使用无桌面模式。

[安装](#安装) · [Shell 与目录导航](#shell-与目录导航) · [文件查找与阅读](#文件查找与阅读) · [tmux 会话](#tmux-会话) · [Tabby 桌面终端](#tabby-桌面终端) · [编辑器](#编辑器) · [Git 与 Gitoui](#git-与-gitoui) · [Codex CLI](#codex-cli) · [任务与笔记](#任务与笔记) · [系统工具与运行时](#系统工具与运行时) · [配置与维护](#配置与维护)

</div>

## 安装

### 系统要求

| 项目 | 要求 |
| --- | --- |
| 系统与架构 | 使用 APT 的 Ubuntu 或 Debian，`x86_64` 或 `aarch64` |
| 安装入口 | Git、Bash 和 Python 3.10 或更新版本。用日常账户运行，脚本会在安装系统软件包时调用 `sudo` |
| 网络 | 完整安装需要访问 APT 软件源、OpenAI、GitHub、Node.js 下载站、npm 和 Cargo 软件包源。自动安装 Rust 时还需访问 `static.rust-lang.org` |
| 桌面环境 | 默认安装 Tabby 和字体。部署前退出正在运行的终端 |
| Rust 工具链 | 无需预装。构建 Gitoui 和 SSHub 时优先复用 PATH 或 `${CARGO_HOME:-$HOME/.cargo}/bin` 中的 Rust 和 Cargo 1.90.0+。否则自动校验并安装 1.97.1 到 Kael 数据目录的 `opt/rust`，不更改用户的默认工具链 |
| 可选组件 | 自行安装 Neovim 和 Tree-sitter CLI。已有 `~/anaconda3` 时可使用 Conda |

### 首次安装

在终端中运行以下命令。先查看预览，再执行与使用场景相符的安装命令。

```sh
git clone https://github.com/SprInec/kael-terminal.git
cd kael-terminal
./bootstrap.sh --dry-run
./bootstrap.sh
./install.sh doctor
exec zsh -l
```

在 SSH 主机或无桌面系统上，使用 `./bootstrap.sh --headless --dry-run` 预览，然后运行 `./bootstrap.sh --headless` 和 `./install.sh doctor --headless`。进入新 Zsh 后，运行 `kael-tmux new-session -A -s dev` 打开第一个命名会话。下文的路径示例以仓库根目录为起点。

| 场景 | 命令 | 结果 |
| --- | --- | --- |
| 命令手册 | `kael` | 按 `/` 搜索，`Tab` 切换分类，`Enter` 展开，`p` 打印示例，`q` 退出 |
| 卸载 | `./uninstall.sh` | [移除 Kael 并恢复原配置](#卸载) |
| 日常更新 | `./update.sh` | [预览与增量更新](#更新检查与回滚)，沿用已有安装模式 |
| 完整桌面安装 | `./bootstrap.sh` | 安装系统依赖和固定版本工具，构建 tmux、Gitoui、SSHub，部署 Tabby、配置与字体 |
| 无桌面安装 | `./bootstrap.sh --headless` | 同样安装命令行工具并构建 Gitoui、SSHub，跳过 Tabby、桌面字体和 Yazi 字形插件 |
| 系统依赖已备齐 | `./bootstrap.sh --skip-apt` | 跳过 APT，继续下载、构建和部署。提前准备 Python 3.10+、`zsh`、`libdbus-1-dev` 等系统依赖，仍会按需安装 Rust；选择 Tabby 时还需预装 `tabby` |
| 仅部署配置 | `./install.sh` 或 `./install.sh --headless` | 写入配置。桌面模式部署本地 Tabby 插件，第三方 npm 插件由完整安装提供 |
| 检查安装 | `./install.sh doctor` 或 `./install.sh doctor --headless` | 列出主要可执行文件的位置，并按模式检查定制 tmux 和 Tabby 插件 |

`--dry-run` 适用于安装预览和配置部署。部署会备份要替换的用户文件与链接，包括现有的 Codex 和 Tabby 配置。若需要手动备齐 APT 依赖，先用不带 `--skip-apt` 的预览查看依赖清单。桌面安装完成后运行 `tabby`，打开的本地配置默认使用 Zsh 登录 Shell。

如果第三方软件源报 `NO_PUBKEY` 等错误，导致 `apt-get update` 返回 100，安装脚本会保留报错并尝试使用本机可用的索引。旧索引可能已过期。脚本保留 APT 签名校验，不会修改软件源。若依赖安装失败，脚本会停止。请按报错中对应仓库的官方说明修复密钥，运行 `sudo apt-get update` 验证后再重试。

### 终端预览

在交互终端运行 `./bootstrap.sh`、`./install.sh`、`./update.sh` 或 `./uninstall.sh` 时，默认先打开计划清单。按 **Tab** 切换分类，**↑/↓** 或 **j/k** 移动，**PgUp/PgDn** 翻页，**Enter** 查看详情。按 **x** 请求执行，**y** 确认整个计划，**n** 返回，**q** 取消。筛选只改变显示范围。

确认后，执行界面会显示当前阶段、进度、用时和最近的日志。窗口缩窄时，长行会自动换行。遇到 sudo 提示时可直接输入密码。执行结束后自动返回终端，保留结果摘要、备份位置（如有）和日志路径。失败时还会显示退出码及最近的错误信息。

交互执行的日志按次保存在 `${XDG_STATE_HOME:-$HOME/.local/state}/kael-terminal/logs/`，仅当前用户可读写，卸载时保留。日志可能包含本机路径和第三方工具的输出，分享前请检查内容。预览和 `--no-tui` 不生成这类日志。

`--tui` 保留只读浏览，`--dry-run` 打印文本预览，`--no-tui` 跳过确认直接执行。更新预览会获取上游信息，确认后才快进。完全离线可用 `./update.sh --local --tui`。

**自动化**　CI、非交互输入输出、`TERM=dumb` 和 `KAEL_UI=plain` 默认直接执行。需要预览时请显式使用 `--dry-run`。窗口过小或缺少 curses 时，默认交互流程只打印计划并停止。设置 `NO_COLOR=1` 可关闭配色。

**搜索与分屏进度**　按 `/` 输入工具名、路径或操作，按 Enter 确认，Esc 清空。Kael tmux 的窗格边框会跟随筛选后的选中位置。执行安装、更新、卸载或回滚时，边框按阶段和文件数量显示进度，百分比不代表剩余时间。设置 `KAEL_PROGRESS=off` 可单独关闭上报。

其他脚本可在仓库根目录调用同一接口。下例在当前 tmux 窗格显示 42%，子 Shell 退出时清除。

```sh
(
    . ./libexec/terminal.sh
    trap 'ui_progress clear' EXIT
    ui_progress 42
    sleep 1
)
```


### 组件版本

版本来自仓库中的下载清单和构建脚本。APT 软件包版本由系统软件源决定。

| 来源 | 组件 |
| --- | --- |
| 固定下载包 | Starship 1.26.0、Yazi 和 `ya` 26.9.1、ouch 0.8.3、Tudo 1.1.0、zoxide 0.10.0、fzf 0.75.0、eza 0.23.5、dust 1.2.6、btop 1.4.8、Atuin 18.24.3、bat 0.26.1、Glow 3.0.0、Node.js 22.23.5（含 npm） |
| 官方独立版 | Bootstrap 和增量更新使用 [Codex 官方安装脚本](https://chatgpt.com/codex/install.sh) 获取最新版。卸载 KaelTerminal 时保留独立版 |
| 本地构建 | tmux 使用随仓库分发的独立边框源码快照和 Kael 补丁；Gitoui 0.5.5 和 SSHub 0.22.3 使用固定源码与本地补丁 |
| 桌面组件 | Tabby 1.0.238；Tabby 有 5 个锁定版本的 npm 插件和 2 个本地插件，使用配套字体 |

安装器校验下载包的 SHA-256。可在 [下载清单](libexec/releases.tsv)和 [Tabby 插件锁文件](config/tabby/plugins/package-lock.json)中查询版本。

### 命令手册

在新开的 Zsh 中输入 `kael`，也可以在仓库内运行 `./bin/kael`。手册沿用 tmux 的草绿色 `#b1e969`。Tabby Canvas 用 24% 不透明度绘制选中项的草绿色底纹，文字保持不透明。在至少 62 列、20 行的彩色终端中，KAEL 字标启动时播放约 2.8 秒的 [TerminalTextEffects Burn](https://github.com/ChrisBuilds/terminaltexteffects/blob/main/terminaltexteffects/effects/effect_burn.py) 点阵动画。46×8 个点独立点燃，同一字符格的点共享前景色。按任意键可跳过并直接操作。余烬经过暖金色过渡到草绿、青绿和深绿的斜向渐变。真彩色终端使用 25 个色阶，每 3.6 秒交替扫过金白色窄光和薄荷绿柔光。用 `KAEL_NO_MOTION=1 kael` 保留渐变并关闭动画，或用 `NO_COLOR=1 kael` 同时关闭着色和动画。

| 操作 | 按键 |
| --- | --- |
| 搜索命令名、示例、用途或参数 | `/` 输入，`Enter` 确认，`Ctrl+U` 清空，`Tab` 切换分类 |
| 浏览命令树 | 默认折叠。空格切换，`→` 展开或进入子项，`←` 折叠或返回父项。用 `kael tmux 快捷键` 直达速查页 |
| 展开完整条目 | `Enter` 打开或返回，`↑↓`、`j/k` 滚动，`PgUp/PgDn` 翻页，`Home/End` 跳转 |
| 选择示例 | 详情页用 `[`、`]` 切换，`p` 退出并打印当前示例。不会执行示例 |
| 查询本机帮助 | 支持的条目按 `h` 切换帮助和内置说明，按 `t` 筛选子命令，`←/→` 切换主题 |
| 在长文内查找 | 详情或帮助页按 `/` 输入并确认，`n/N` 切换结果，`Esc` 返回，`q` 退出 |

内置说明覆盖项目命令和常用第三方选项。仅在请求本机帮助时调用预设的帮助参数或本地手册，内容和语言取决于本机版本。Yazi、Tudo 等交互程序使用内置说明。工具或手册缺失时仍可浏览内置示例。

```sh
kael gitoui
kael Linux        # 浏览 Linux 常用命令、参数与示例
kael --list -- --headless
kael --json | jq '.[].examples[]'
kael --help-for 'git log'
kael --help-for 'codex exec'
```

### 自定义快捷键

运行 `kael --keys`，或在手册首页按 `F2`。在 tmux 命令面板中搜索“快捷键设置”也能打开。已有安装可用 `./install.sh --only shortcuts` 单独更新。Tabby 配置读写需要 PyYAML，Python 3.10 读取 Yazi 配置需要 tomli。

| 操作 | 按键 |
| --- | --- |
| 选择范围 | `Tab` / `Shift+Tab` 循环切换。数字 `6` 至 `9` 依次打开 Tabby、Zsh、Neovim、Yazi，`0` 查看已修改项 |
| 搜索和修改 | `/` 搜索操作、键名或命令，`Enter` 结束搜索。选中操作后再按 `Enter` 录制，或按 `e` 手输，`Esc` 取消 |
| 保存和恢复 | `d` 解绑，`r` 恢复当前项，`R` 确认恢复全部。按 `s` 保存，`q` 退出。交换冲突按键时先解绑其中一个 |

要用 `F6` 直接新建窗口，按 `D`（Shift+d）进入“直达”，按 `/` 搜索 `新建窗口`，按两次 `Enter`，再按 `F6` 和 `s`。原来的前缀加 `c` 仍然可用。要修改前缀后的按键，按 `2` 进入“前缀键表”。

“直达”分组为尚无直达键的 tmux 前缀操作预留了未绑定项。可用 Ctrl、Alt 组合键或功能键，按 `d` 解绑后再保存即可取消直达。复制模式等专用键表仍可单独编辑。其他服务在下次启动时读取改动。Tabby 可能先截获组合键，tmux 直达键也可能覆盖应用内按键。

应用内按键请按原生格式输入，如 Tabby 的 `Ctrl-Shift-K`、Zsh 的 `^X^K`、Neovim 的 `<leader>gg`、Yazi 的 `g g`。重新打开对应应用后生效。Zsh 与 Neovim 启动后更新操作列表，Neovim 显示启动阶段注册的全局映射。Yazi 读取本机版本内置的预设与插件键表。保存前建议退出 Tabby，避免它在退出时回写旧值。

个人改动保存在 `${XDG_CONFIG_HOME:-~/.config}/kael-terminal/shortcuts.json`。手册、`--list` 和 `--json` 会同步显示改键。首次修改现有的 Tabby、Yazi 或生成的 Zsh 按键文件时，会在旁边保留 `.before-kael-keys` 备份。下文列出默认按键。

## Shell 与目录导航

Zsh 在交互会话中加载 Kael 工具目录、补全和历史设置。Starship 展示主机、时间、当前路径、Git 和当前项目适用的语言或工具模块。GitHub／GitLab 标识依据当前分支的跟踪远端从本地 Git 配置推断。先进入一个已检出的项目，再练习下面的操作。[Zsh 配置](config/zsh/terminal-tools.zsh) · [Starship 配置](config/starship/starship.toml) · [远端标识脚本](config/starship/git-host.py)

| 工具或插件 | 如何使用 | 本项目的设置 |
| --- | --- | --- |
| Zsh 补全 | 输入 `ssh` 后连按两次 `Tab`，继续输入缩小范围。单个候选按一次 `Tab` 直接填入 | [Kael 补全菜单](config/zsh/completion.zsh) 使用 ZLE，最多显示 8 项，窄窗格隐藏预览。其他上下文保留系统补全 |
| zsh-autosuggestions | 输入以前执行过的命令开头，按 `→` 接受建议 | 使用 APT 安装的插件文件 |
| zsh-syntax-highlighting | 输入命令时查看着色，便于识别引号、选项和命令名 | 在其他行编辑插件之后加载 |
| Starship | `starship explain` 查看当前提示符的模块。`git branch -vv` 查看跟踪关系 | 使用自定义图标、Git 状态和分支标识 |
| Atuin | 按 `Ctrl+R`，输入关键词，按 `Tab` 放回命令行编辑，或按 `Enter` 执行选中命令 | 历史默认保存在本机，关闭自动同步。命令行可用 `atuin search 'git'` 搜索 |
| fzf | 按 `Ctrl+T` 选取路径，或运行 `rg --files config \| fzf` 从文件列表选择 | `Ctrl+R` 交给 Atuin，fzf 的 `Alt+C` 被关闭 |
| zoxide | 先用 `cd` 访问项目，再用 `z kael-terminal` 跳回。`zi kael` 交互选择，`zoxide query -l` 列出已记录的目录 | 随 Zsh 启动并跟踪目录访问 |

### 补全菜单

输入 `ssh `、`git log --` 或 `adb -s ` 后连按两次 `Tab`。菜单按精确匹配、前缀、子串和非连续字符排序，结合最近使用时间和频率。`ssag` 可补为 `ssh-agent`，`gco` 可补为 `git checkout`，同名命令优先。选择只填入命令行。菜单使用白字和贴合文字宽度的青绿底色，Tabby Canvas 将底色绘制为 24% 不透明度。

| 菜单内按键 | 操作 |
| --- | --- |
| `Tab` / `Shift+Tab`、`↓` / `↑` | 切换候选，`Home` / `End` 跳转首尾，`PgUp` / `PgDn` 翻页 |
| `Enter`、`Esc` / `Backspace` / `Ctrl+G` | 填入选中内容，或恢复打开菜单前的输入 |
| `Ctrl+Space` | 标记或取消多选，按标记顺序填入。支持 `git add`、`git restore`、`cp`、`mv` 和 `adb push` 的本地源文件等 |
| `Ctrl+F`、`Ctrl+U` | 切换模糊匹配，或清空筛选内容 |
| `←` / `→`、`Ctrl+/` | 返回上级、进入目录，或切换预览 |
| 鼠标滚轮 | 上下滚动预览，每次 3 行，保持当前选中项不变。最多预览 256 行，文本文件限前 64 KiB |
| `Ctrl+Y`、`Ctrl+R`、`?` | 复制候选、刷新缓存、查看按键。复制优先使用系统剪贴板，不可用时可通过 ZLE 粘贴 |

少于 40 列时仅显示名称，40 列起显示文件图标和说明，70 列起自动预览，100 列起显示更多主机、设备和提交信息。预览在停留约 100 毫秒后读取。输入引号、管道或在行中编辑时，由原生补全处理。`KAEL_COMPLETION=native zsh -l` 可切回多列菜单。

- **SSH** 读取 `~/.ssh/config` 中的明确别名和 `Include`，补充已知主机及系统主机名，不执行 `Match exec`。支持 `ssh user@` 和 `ssh -F`。
- **Git** 为 `add`、`restore` 提供文件状态，`switch` 显示分支与上游差异，`checkout` 包含标签和路径，`show` 显示最近 100 个提交，`stash apply` 显示暂存记录。仅查询本地仓库。
- **ADB** 支持设备、Shell 命令、远程目录和文件属性。远程查询限时 1.2 秒，缓存 2 秒，慢查询检测断开。`push` 在本地源文件阶段不访问设备，最近选过的绝对目标目录按设备保留在当前 Shell。系统补全回退不受此超时控制。
- **排序与参数** 初次读取最近 300 条 Zsh 历史记录，随后在当前 Shell 内更新，目录参考 zoxide。Git、ADB、SSH、Docker、tmux、kael 的常用参数有离线中文说明。

仅更新菜单运行 `./install.sh --only completion`，无桌面环境加 `--headless`。重新启动 Tabby，已有 tmux 窗格执行 `exec zsh -l`。Tabby 的窗口显示、搜索和 AgentDeck 修复分别使用 `Ctrl+Alt+Space`、`Ctrl+Alt+F`、`Ctrl+Alt+R`。

[Atuin 使用指南](https://docs.atuin.sh/latest/guide/basic-usage/) · [Atuin 配置](config/atuin/config.toml)

## 文件查找与阅读

### Yazi 文件管理器

在 Zsh 中运行 `y config`。按 `→` 进入选中的目录，按 `←` 返回上一级。浏览到目标目录后按 `q`，Shell 会切换到最后所在的目录。按大写 `Q` 退出并停留在启动前的目录。

| 操作 | 按键或命令 |
| --- | --- |
| 查看帮助 | `F1` 或 `~` |
| 打开选中的文件 | `Enter`。按 `O` 查看可用的打开方式，文本编辑使用 `VISUAL`、`EDITOR` 或 Vim |
| 按名称／内容搜索 | `s` 调用 fd，`S` 调用 ripgrep |
| 显示隐藏项、选择文件 | `.` 切换隐藏项，`Space` 切换当前文件的选中状态 |
| 复制、剪切、粘贴 | `y`、`x`、`p` |
| 创建或改名 | `a` 创建文件，名称以 `/` 结尾时创建目录。`r` 重命名 |
| 管理上游插件 | `ya pkg list` 查看包清单，`ya pkg --help` 查看管理命令 |

Kael 主题将 tmux 的绿系配色应用到文件列表、快捷键提示、输入、补全和其他弹窗。桌面部署配套安装明暗两套图标配置与字体，列表和弹窗使用同一尺寸基准。无桌面模式使用 Yazi 原有字形。[打开方式、主题与本地插件](config/yazi/) · [Yazi 按键指南](https://yazi-rs.github.io/docs/quick-start/)

可选插件由 `ya pkg` 管理。运行 `ya pkg add yazi-rs/plugins:git yazi-rs/plugins:piper yazi-rs/plugins:toggle-pane MasouShizuka/projects ndtoan96/ouch` 后，运行 `./install.sh` 写入已安装插件的配置。Markdown 和 CSV 分别用 Glow 和 bat 预览，`C` 使用 ouch 打包，`T` 最大化或恢复预览栏，`t p` 显示或隐藏预览栏。`t s` 保存项目，`t l` 选择项目，`t L` 恢复最近的项目。[Yazi 插件配置](config/yazi/plugin-settings/)

Bootstrap 安装 ouch 0.8.3，并部署 Zsh 补全和手册页。命令行可用 `ouch compress file1 file2 archive.zip` 打包，用 `ouch decompress archive.zip` 解压，用 `ouch list archive.zip` 查看内容。ouch 没有独立的用户配置文件；Yazi 的预览参数和 `C` 按键位于[插件配置](config/yazi/plugin-settings/ouch/)。

### SSHub 远程文件传输

SSHub 读取 `~/.ssh/config` 中的主机，可用本地／远程双栏浏览及传输文件。`./bootstrap.sh` 和 `./bootstrap.sh --headless` 都会默认构建 SSHub。只重建 SSHub 时，备齐 Rust/Cargo、`libdbus-1-dev`、`pkg-config`、`build-essential`、`patch`、`perl` 和 `openssh-client`，再运行 `./vendor/sshub/build.sh`。构建会校验上游源码的 SHA-256、应用 Kael 界面补丁，并使用锁定依赖将程序安装到 Kael 的工具目录。桌面和无桌面部署都会写入默认配置和主题。

运行 `sshub` 后，按 `F6` 搜索主机，或按 `2` 打开 SFTP。选中主机后按 `Enter` 连接，用 `Tab` 切换面板，用 `←` 或 `→` 将文件加入队列，再按 `c` 开始传输。Kael 主题用深灰绿作为底色，浅绿突出当前标签、选中行和焦点面板。默认关闭启动动画、主动 Ping 和启动更新检查。 [构建脚本](vendor/sshub/build.sh) · [配置与主题](config/sshub/) · [SSHub 按键指南](https://github.com/Petyok/SSHub/blob/v0.22.3/README.md#keybindings)

### 命令行速查

| 工具 | 示例 | 用途 |
| --- | --- | --- |
| ls | `ll`、`la`、`l` | 查看详情、隐藏项或多列列表 |
| eza | `lt`、`lgit`、`eza -al --git config` | 看两层目录树，或在列表中查看 Git 状态 |
| tree | `tree -L 2 config` | 输出适合复制和对照的目录结构 |
| fd / fdfind | `fd -e toml . config` | 按文件名或扩展名查找路径。APT 的 `fdfind` 由安装器提供 `fd` 入口 |
| ripgrep | `rg -n -g '*.toml' 'theme' config` | 按文件类型搜索内容并显示行号 |
| bat | `bat --style=numbers bootstrap.sh` | 带语法高亮和行号地阅读文件。分页时按 `q` 返回 |
| Glow | `glow README.md`、`glow -t .`、`glow -p README.md` | 渲染单份 Markdown、打开目录浏览界面或通过分页器阅读 |
| jq | `jq '.dependencies \| keys' config/tabby/plugins/package.json` | 提取 JSON 字段，此例列出 Tabby 插件 |
| file | `file fonts/StarshipPromptIcons/StarshipPromptIcons-Regular.ttf` | 识别文件类型 |
| Chafa | `chafa --format=symbols 路径/图片.png` | 用终端字符预览图片。替换为实际图片路径，桌面模式通过 APT 安装 |

安装 eza 后，`ls`、`eza`、`l`、`ll`、`la`、`lt` 和 `lgit` 在终端中自动显示文件类型图标。管道和重定向默认不带图标。`ls --icons=never` 可临时隐藏图标，`command ls` 调用系统版本。原生 Zsh 多列路径补全也显示图标，选中时只填入路径。`lg` 启动 Gitoui。

Tabby Canvas 将 eza 列表中的图标绘制成与 Yazi 一致的尺寸。保留默认的两格间距（`EZA_ICON_SPACING=2`）以容纳完整字形。更新后完全重启 Tabby 以加载新字体。

Glow 默认使用自动配色、80 列折行，交互模式开启鼠标，直接输出时默认关闭分页。`glow config` 打开用户配置。[Glow 配置](config/glow/glow.yml)

## tmux 会话

tmux 在一个终端中管理多个窗口与窗格。关闭客户端或暂离后，会话里的进程仍可继续运行。`kael-tmux` 启动本项目构建，读取独立边框配置，并按客户端选择套接字。请从 tmux 外执行第一个命令。

```sh
kael-tmux new-session -A -s dev
kael-tmux list-sessions
kael-tmux attach-session -t dev
```

第一条命令新建或进入 `dev`。按 `Ctrl+B`、`d` 暂离后，再运行其余命令查看和恢复会话。在 tmux 外直接运行 `kael-tmux` 会新建或进入 `work`。已位于 Kael 会话时，启动器复用当前套接字，通常可直接运行 `kael-tmux list-windows` 或 `kael-tmux list-panes`。

按 `Ctrl+B`、`Shift+O` 打开 SessionX 弹窗，可模糊搜索并预览会话。当前会话的右侧预览列出窗口和窗格，其他会话还显示近期输出。按 `Enter` 切换；输入新名称后按 `Enter` 可创建会话，按 `?` 切换预览。插件固定在 [vendor/tmux-sessionx/](vendor/tmux-sessionx/) 并随配置部署，无需 TPM；外观和快捷键在 [tmux.conf](config/tmux/tmux.conf) 中设置。

| tmux 直接按键（无需前缀） | 操作 |
| --- | --- |
| `Ctrl+W`、`Ctrl+S`、`Ctrl+A`、`Ctrl+D` | 在上、下、左、右新建窗格，沿用当前目录 |
| `Alt+W`、`Alt+S`、`Alt+A`、`Alt+D` | 聚焦上、下、左、右相邻窗格，到达边缘时停留 |
| `Ctrl+Q` | 直接关闭当前窗格，未保存的内容可能丢失 |

tmux 会先于窗格内的应用接收这些按键。使用旧版 Tabby 配置时，请在快捷键设置中清除同名绑定。

| 按 `Ctrl+B` 后再按 | 操作 |
| --- | --- |
| `c`、`n` 或 `p` | 新建窗口，或切换到下一个／上一个窗口 |
| `%` 或 `"` | 在右侧／下方分屏 |
| 方向键 | 切换窗格 |
| `z` | 放大当前窗格，再按一次恢复 |
| `F`（大写） | 在浮动和平铺之间切换当前窗格 |
| `[` | 进入复制模式。可用滚轮浏览历史，用 `q` 退出复制模式 |
| `d` | 暂离会话 |
| `?` | 查看当前键绑定 |

### Kael Command Palette

按 `Ctrl+B` 再按 `Space` 打开右下角命令面板，无需等提示层出现。Prefix 提示和命令面板沿用终端默认背景。输入中文、工具名或英文关键词（如 `layout`、`monitor`）模糊搜索，用方向键选择，按 `Enter` 执行，按 `Esc` 取消。面板使用 fzf，至少需要 26 列、8 行工作区。

面板沿用 tmux 默认草绿强调色 `#b1e969`。按 `Alt+1`、`Alt+2`、`Alt+3` 分别筛选工具、监控和窗格操作，`Alt+0` 或 `Ctrl+U` 恢复全部。按 `Tab` 和 `Shift+Tab` 移动选择。宽面板会显示分组、别名和快捷键，底部说明选中命令的作用。

面板复用 tmux 快捷键，可管理窗格、窗口、会话和复制模式。原来的轮换布局操作改为 `Ctrl+B` 再按 `Alt+Space`，也可搜索“轮换布局”。Yazi、Neovim、Gitoui、Codex、SSHub、btop 和 Tudo 会在当前窗格的目录中新开窗口。

### 边框、状态栏与图像

**Tabby 独立窗格画布**　Tabby Canvas 按窗格 ID 分配独立画布，单独绘制底部状态栏。顶部标题和底边框合计占一行，工作区多出一行正文。上下分屏仍共用分隔行。正文沿用原有字号、行距和字符网格。tmux 继续管理会话、分屏关系和程序的终端尺寸。窗口被裁切、服务版本较旧或布局不兼容时，插件自动使用原来的绘制方式。要手动关闭，在 Tabby 配置的 `kaelEffects` 下设置 `paneLayout: false` 并重启 Tabby。

tmux 和 Gitoui 的右键菜单、快捷键提示和状态栏预览会保留框线外的文字与图像。刚连接或调整尺寸时，如果没有可用的上一帧，菜单会把框线贴到字符格外沿。已有桌面安装可运行 `./install.sh --only pane-layout --incremental` 更新插件和边框配置，并用 `vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"` 重建 tmux。完全退出并重开 Tabby，等旧服务中的会话正常结束后再启动新版 tmux。

按下 `Ctrl+B` 后停顿 400 毫秒，工作区右下角会浮出快捷键提示。常用操作按窗格、窗口、会话与工具分组，窄窗口会减少列数。浮层仅在当前客户端显示，保留底部状态栏和窗格焦点。直接按下一键即可执行，按 `Esc` 取消，按 `?` 查看实际绑定。运行 `kael-tmux set -gu @kael-prefix-hint` 可关闭浮层。升级时需重建定制 tmux 并部署配置，已运行的服务在下次启动后支持此功能。

**边框和局部重绘**　新版定制 tmux 与 Tabby 协商后，呼吸和流光由 Tabby 在本地绘制，最高 60 帧/秒，标签页不可见时暂停。下载进度、短时告警等仍沿用 tmux 的状态更新。普通输出只更新内容变化的窗格行，保留相邻窗格的画面。切换布局、浮窗遮挡、选择文字或主题变化时会重新绘制。可在 `kaelEffects` 下设置 `partialRedraw: false` 关闭该优化，或设置 `paneMotion: false` 让本地边框静止。

**右键菜单**　Tabby 独立画布绘制 tmux 和 Gitoui 菜单。方向键、快捷键和操作仍由原程序处理。菜单靠近屏幕边缘时自动调整位置，禁用项保持灰色，鼠标和键盘可以交替使用。平铺和浮动窗格使用相同的菜单样式。长路径优先保留当前目录，随菜单宽度省略父目录。tmux 独立窗格、右键菜单、状态栏悬停预览、资源监控面板、Codex 会话管理面板和 Gitoui 仓库面板共用底色和 7px 背景模糊。每个窗格的底色和模糊效果仅覆盖边框内侧，分屏间隙和外边距保留终端原背景。背景不透明度由 `kaelEffects.menuOpacity` 控制，默认值为 `0.65`，设为 `1` 可使用不透明背景。文字、图标和快捷键保持清晰。设置 `kaelEffects.graphicalMenus: false` 可关闭图形菜单。刚连接时已打开的菜单或无法完整识别的菜单使用原生显示。修改配置后请重启 Tabby。

**拖动标题重排分屏**　按住鼠标左键拖动平铺窗格顶部的编号或标题。拖到同一窗口内另一窗格的中央松开可交换位置，靠近左、右、上、下边缘松开可将分屏移到对应一侧。绿色预览框标出移动后的实际位置，蓝色框表示交换，橙色提示表示空间不足。框内显示方向和窗格编号。按 `Esc` 或拖回原窗格松开可取消，拖动标题外的分隔线仍可调整大小。新版 Tabby 使用单独的预览层，底下的 Yazi 状态栏、提交图和日志保持原样。旧服务继续使用原生预览。悬停查看窗口预览时，光标暂时隐藏，移出后恢复。

平铺和浮动窗格均使用独立边框。按 `Ctrl+B` 再按大写 `F`，或在右键菜单选择 Float，可将活动窗格切换为居中的悬浮窗。默认外框宽、高分别为 tmux 工作区宽、高的 80%，不含状态栏，按整列和整行取整。可以手动移动或调整大小，切回平铺时按当前布局归位。右键窗格可分屏、交换、标记或调整浮动窗格的大小与位置。活动窗格同时满足多个状态时，基础边框颜色按下表从上到下取第一个匹配项。

| 窗格状态 | 边框颜色 | 触发条件与效果 |
| --- | --- | --- |
| 命令执行失败 | 珊瑚红 `#ff746c` | 在 Kael 会话中，Zsh 的 Starship 提示符收到非零退出码。边框在聚焦和失焦时均整圈渐亮渐暗，开始执行下一条命令时清除 |
| 已标记 | 橙色 `#ff9f43` | 在窗格右键菜单选择 `Mark`。聚焦和失焦时均整圈渐亮渐暗 |
| 交互式远程会话 | 浅粉 `#ffe1ea` | 自动识别 SSH、ADB Shell、Mosh 或 Dropbear。聚焦时整圈渐亮渐暗，失焦时顺时针流光 |
| 模型训练 | 紫色 `#b69cff` | 识别前台 `torchrun`、`deepspeed`、受支持的 Accelerate 启动命令以及 Python 训练脚本或模块，例如 `python -m project.train`。聚焦时整圈渐亮渐暗，失焦时顺时针流光 |
| 复制模式 | 浅金 `#ebd99c` | 在活动窗格按 `Ctrl+B`、`[` 进入复制模式 |
| 同步输入 | 青绿 `#42d9c8` | 当前窗口开启 `synchronize-panes`，输入会发送到多个窗格 |
| 前台 Neovim | 跟随 Lualine 的模式区配色 | 窗格边框和标题在聚焦与失焦时均使用当前模式色。活动窗格的模式色也会应用到底部 tmux 状态栏 |
| 普通本地窗格 | 草绿 `#b1e969`，失焦时为淡青绿 `#2e3432` | 活动窗格默认整圈渐亮渐暗 |

可以同时标记多个窗格。右键选择 `Mark` 或 `Unmark`，也可以按 `Ctrl+B` 再按 `m`，单独切换当前窗格的标记。按 `Ctrl+B` 再按大写 `M` 清除当前 tmux 服务中的全部标记。`Swap Marked` 使用最近标记的窗格。取消标记或关闭该窗格后，会回退到上一个仍有标记的窗格。

菜单打开时，边框从左上角顺时针填充，亮点表示当前项在筛选结果中的位置。Zsh 补全使用薄荷绿 `#85e6bd`，`kael` 命令手册、命令面板和分页使用青绿色 `#42d9c8`。例如筛选后只剩两项，选中第二项时边框会填满。关闭菜单或筛选无结果时恢复原样。任务、传输、命令失败和 Mark 优先显示。普通程序原地刷新的 `Page 3/10` 等带标签计数也可触发导航，单独的 `3/10`、裸百分比和常见资源使用率不会触发。

识别到传输进度时，蓝色边框沿顺时针方向填充，未填充部分沿用失焦窗格的淡青绿 `#2e3432`。可用 `kael-tmux task run -- cargo test` 为编译或测试显示任务状态。运行中为天蓝 `#7ccbff`，成功时薄荷绿 `#85e6bd` 短暂亮起，失败时珊瑚红 `#ff746c` 短闪两次后持续渐亮渐暗，切走焦点后仍保留。用 `kael-tmux task clear` 清除任务状态。`kael-tmux task warn` 会在失焦窗格顶部显示琥珀色 `#f3b849` 提示，重新聚焦时清除。

底部状态栏沿用活动窗格基础边框的强调色，显示会话、窗口、前缀状态和当前路径，并读取本机的 Git、CPU、内存、磁盘、主机名和时间信息。窄窗口会压缩字段，识别到前台 Codex 或 Claude 时会显示相应标识。

**Codex 项目与会话**　单击底部 Codex 图标，按 `Ctrl+B` 再按 `Shift+A`，或在命令面板中搜索“Codex 项目与会话”。图标与 CPU、GPU 同色，旁边的数字是当前 tmux 服务的前台 Codex 窗格数。金色 `◆` 表示待确认，绿色 `▶` 是执行中的任务估计数，含本机后台任务。`✓` 和 `!` 分别提示未读的完成结果和失败或中断结果，按会话计数。Tabby Canvas 直接在图标和数字上显示动效。执行时柔和呼吸，待确认时节奏加快，未读结果增加时高亮一次。图标基础色始终与 CPU、GPU 一致。空间不足时优先保留待确认提醒。悬停 350 毫秒查看概览。

悬浮概览和工作区顶部显示当前 Codex 账号。ChatGPT 登录时显示完整登录邮箱、套餐和订阅截止日期（如有），API Key 登录时只显示登录方式。信息来自本地 `$CODEX_HOME/auth.json`，不联网校验，可能滞后。使用系统钥匙串等方式保存凭据时可能显示“账号未知”。

工作区在 `Codex Workspace` 右侧显示账号。悬浮概览和工作区均用彩色进度条显示本周剩余额度和本地重置时间，Plus 账号另显示 5 小时额度。悬浮时按需读取，工作区每 5 秒检查最近 8 个会话的本地日志，只使用与当前账号和用户匹配的最新 Codex 用量记录。数据可能滞后，缺少记录或重置后尚未更新时显示 `—`。

顶部数字可点击筛选，再次点击或按 `Esc` 取消。“今日完成”按本地日期统计当天有已完成轮次的不同会话。同一会话完成多轮只计一次。悬浮面板优先显示待确认项、任务耗时和最近完成记录，任务下方的“上下文”百分比表示上下文占用估算。

宽屏同时展示项目、会话和详情，拖动内部分隔线调整列宽。在各列内滚动可独立浏览。悬停项目时底部显示路径。单击底部 ID 可复制完整值，即使当前只显示了前缀。成功后显示 1.2 秒绿色对勾。ID 会写入 tmux 缓冲区，并通过支持 OSC 52 的终端同步到系统剪贴板。

| 操作 | 默认按键 |
| --- | --- |
| 浏览项目 | `←` 进入项目列，`↑↓` 选择，`→` 返回会话。`Space` 折叠或展开项目列，`o` 切换项目排序 |
| 项目分组 | 单击分组标题折叠或展开，`c` 切换当前项目组。最近访问按本地访问和会话更新时间排列，最多展示六个未收藏项目 |
| 列表布局 | `b` 切换紧凑或舒展模式并记住偏好。首次打开时根据高度选择。单击选择，双击打开 |
| Markdown | 最近对话、通知详情和专注阅读支持标题、强调、列表、任务勾选、引用、链接、代码块和表格。窄栏自动折行，链接仅显示文本和地址 |
| 专注阅读 | `z` 全宽阅读用户与助手消息，方向键或翻页键滚动。再按 `z` 或 `Esc` 返回 |
| 管理收藏 | 在项目或会话上按 `v` 收藏或取消，`p` 同样可置顶。收藏项目会包含项目下的会话。`r` 设置本地别名，留空恢复 |
| 切换视图 | `Tab` 切换全部、在线、本地归档、收藏、已完成、通知和通知历史。`g` 按今天、昨天、近七天和更早分组 |
| 搜索 | `/` 即时筛选标题、项目、目录、分支或 ID。`s` 输入关键词后按 Enter，后台搜索本地用户和助手消息。`Esc` 取消或清除 |
| 查看详情 | `d` 展开或收起，使用滚轮或方向键翻阅。可查看最近提问和回复、模型、推理强度、本轮及累计时长、Token 和缓存用量 |
| 打开和分叉 | `Enter` 跳到在线窗格，或在原目录新建窗口执行 `codex resume`。无对应窗格的后台任务会打开详情。`n` 新建，`f` 用 `codex fork` 从已识别的会话分叉 |
| 处理提醒 | `i` 进入或退出通知中心。`Shift+H` 切换通知历史。打开会话后结果标为已读，`Shift+R` 标记当前项已读，`u` 全部已读，`m` 静音或恢复结果提醒。待确认项保留到提示消失 |
| 删除与还原 | 在项目栏或会话栏按 `x` 或 `Delete`，也可右键选择删除。确认后移入面板回收站，按 `Shift+T` 选择还原。项目删除覆盖该目录的全部会话（含本地归档），不受搜索筛选影响，子目录和新建会话不受影响。在线会话及包含它们的项目不能删除。项目文件和 Codex 原始记录保留 |
| 本地整理 | `a` 归档或还原离线会话，`q` 退出。运行 `kael --keys` 后按 `Shift+X` 可修改面板内按键，`2` 或 `D` 可调整前缀键或直达键 |

右键单击底栏 Codex 图标可直接打开工作区、通知中心或历史。右键单击项目、会话或通知，或按 `F9` 打开选中项菜单。可直接复制路径、ID 或恢复命令，在项目目录打开终端，或整理会话。菜单支持单击、方向键、回车选择和 Esc 取消。

Tabby Canvas 用连续的方角渐变条显示上下文占比，80% 起转暖黄，95% 起转珊瑚红。普通终端保留双色线条。更新后重启 Tabby 加载新绘制逻辑。系统开启减少动态效果或设置 `kaelEffects.statusMotion=false` 时，停用底栏和工作区 Canvas 动画。

面板只读访问 `$CODEX_HOME`（默认 `~/.codex`）的会话索引、轮次和消息记录与会话日志。任务监控覆盖当前服务的 Codex 窗格及同一 Codex 目录里有轮次记录的本地 CLI 和 exec 任务。审批状态由可见提示推断，后台计数可能因索引延迟或窗格无法对应而有偏差。无法识别的窗格显示窗口和窗格编号。上下文比例根据最近一次用量与上下文上限估算，缺失数据用 `—` 表示。

从首次采样开始，通知中心按会话合并最近 24 小时的未读结果。通知历史按轮次保留 30 天的完成、失败、中断和已识别的审批提醒，同一轮的连续审批提示只记录一次。已读或静音不删除记录。历史详情从仍可用的本机会话中读取该轮消息。通知、收藏、别名和归档仅存于 `${XDG_STATE_HOME:-~/.local/state}/kael-terminal/codex-sessions.sqlite`。全文搜索按需运行，不建立正文副本。共享屏幕时注意详情会展示对话片段，可用 `kael-tmux set -g @kael-window-preview off` 关闭悬停预览。`KAEL_REDUCED_MOTION=1` 关闭字标扫光。更新 Tabby 插件后重启 Tabby 以加载渐隐分隔线。

已有安装可运行 `./install.sh --only codex-sessions` 更新面板配置。悬浮层还需运行 `vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"`，在新启动的 tmux 服务生效。旧服务可用 `kael-tmux source-file "${XDG_CONFIG_HOME:-$HOME/.config}/tmux/status.conf"` 加载点击和快捷键入口。

Tabby Canvas 中，新建窗口的标签展开，关闭时收拢，耗时 235 毫秒。活动标签与左侧会话、Prefix 使用相同的箭头轮廓。非活动标签之间的小箭头两端渐隐，高亮滑过时自动淡出。柔光偶尔斜向扫过整个活动标签，文字和图标保持清晰。会话标签和图标随活动窗格配色在 300 毫秒内过渡。状态栏沿用终端背景，仅会话、活动窗口和 Prefix 保留独立色块。资源字段之间使用两端渐隐的细线。CPU、GPU、内存和磁盘百分比只滚动变化的数位，上升时向上，下降时向下，百分号保持静止。

活动窗口底色在 320 毫秒内拉伸并滑到目标标签。按下 `Ctrl+B` 时，Prefix 标识在 165 毫秒内弹性展开，退出前缀模式时收回。CPU 和 GPU 采用 btop 风格点阵，每秒约更新一次。百分比为一、二、三位数时，图表分别显示最近 20、18、16 次采样。只留一格分隔，百分比右侧保持对齐。优先取 NVIDIA 显卡中的最高利用率，读不到时使用 AMD 的 GPU 忙碌率，读不到 GPU 数据时隐藏该项。空间不足时优先收起曲线，其他渲染器使用盲文点阵字符。

鼠标在非活动窗口标签上停留 350 毫秒，可预览该窗口活动窗格的文本快照。移开鼠标或按键即可关闭。运行 `kael-tmux set -g @kael-window-preview off` 可关闭预览。此功能需要终端报告鼠标移动。

状态栏用面包屑显示路径。仓库根目录跟随窗格强调色，当前目录加粗。Git 区域按颜色区分冲突 `=`、删除 `−`、未暂存 `!`、已暂存 `+`、未跟踪 `?`、领先 `⇡` 和落后 `⇣`。数字表示文件数或提交数。窄屏优先保留分支名与冲突提示。悬停 350 毫秒可查看路径和目录统计，或查看 Git 上游、状态明细与最近三条提交。Tabby Canvas 在切换路径时横向淡入淡出，切换分支时纵向滚动。升级后需启动新版 tmux 服务才能使用新悬浮面板，重启 Tabby 后加载动效。

鼠标在 CPU 或 GPU 区域停留 350 毫秒可在草绿主题的悬浮层查看负载趋势、容量、温度和功耗，移开即收起。负载曲线、逐核读数和内存条按百分比从蓝色经草绿渐变到橙红色。温度使用独立的 30–90°C 色阶，颜色仅表示相对高低。多张 NVIDIA 卡时，小面板显示当前最忙的卡，曲线沿用状态栏历史。运行 `kael-tmux set -g @kael-window-preview off` 会关闭标签、路径、Git 和资源悬停预览。

悬停 `MEM` 可查看内存、缓存与交换空间，`DSK` 显示根文件系统 `/` 的容量与 inode 使用率。仪表盘图标旁是最近 1 分钟的系统平均负载，悬停可对比 1、5、15 分钟的读数，满格对应本机逻辑核数。悬停主机名可查看运行 tmux 的本地用户、内核与开机时长。日期和时间共用本地月历，显示时区和秒数，方括号标记今天。

左键点击 `MEM` 或 `DSK` 打开占用分析。上方是排行，下方是矩形树图。方块面积代表占用量。悬停时底色轻微提亮，移开还原。单击选中后保留高亮和圆点，双击展开程序或目录。Tabby Canvas 在方块中心绘制柔光渐变，边缘逐渐变暗。更新插件后需重启 Tabby 加载渐变和加粗的占用条。小项合并为“其他”，点击后在列表中查看。按 `Tab` 循环切换组合视图、大图和完整列表。面板不足 15 行时仅显示列表。占比按当前列表合计计算，横条以最大项为基准。内存按可执行文件名汇总，展开可查看 PID。扫描较慢时先显示 RSS 估算，再用 PSS 分摊共享内存。权限不足时保留 RSS 标记，合计可能重复计数。磁盘从根目录开始，统计同一文件系统内的实际分配空间，包含隐藏项。Linux 安装时如有支持 OpenMP 的 C 编译器，会启用最多 4 个线程的并行扫描器，否则使用 GNU du。硬链接只计一次，分布在多个目录时归入先扫描到的目录。扫描期间可切换路径，未读到的文件、文件系统开销等会使合计与分区已用不同。

宽屏排行显示程序路径或修改时间，圆角进度条按本层最大项缩放，右侧百分比按本层合计计算。底部操作可单击。

- **MEM**　展开程序并选中一个 PID。按 `x` 请求结束（SIGTERM），或按 `X` 强制结束（SIGKILL），输入目标 PID 后按 `Enter` 确认。强制结束可能丢失未保存的数据。仅支持能核实身份、属于当前用户的进程，需系统支持 pidfd。
- **DSK**　选中目录、文件或链接，按 `d` 或 `Delete`，核对完整路径后输入 `YES` 并回车。面板通过 `gio trash` 移入回收站，无法回收时中止。链接只移走链接本身。回收站仍占用空间。
- 按 `Esc` 取消确认。右键 btop 在空间足够时将 CPU 区放在下方以避免鼠标操作出现空面板提示。MEM 视图至少需要 80 列、24 行可用弹窗空间才能同时显示进程。

用方向键或滚轮选择，按 `Enter` 或双击展开，按 `←` 返回，按 `r` 重新采样，按 `q` 或 `Esc` 退出。磁盘面板用 `.`、`~`、`/` 直达窗格目录、家目录或根目录。右键点击状态栏上的 `MEM` 或 `DSK` 打开独立的 btop 实时视图，磁盘视图按 `i` 切换读写曲线与容量，按 `q` 退出。

CPU 悬浮层按编号显示每个逻辑核的负载条和百分比，超出可用空间时每 3 秒翻页。详情面板沿用悬浮层的热力色阶，历史曲线按采样点着色，进程内存和显存按占总容量的比例着色。进程 CPU 用量按单核计算，超过 100% 时保留实际读数，颜色和进度条在 100% 封顶。顶部保留实时读数，宽度足够时每个核还有独立的近期趋势图。CPU 面板按 `Tab` 折叠核心列表，按 `s` 切换 CPU 和常驻内存排序。GPU 面板按 `←`、`→` 切换显卡。设置环境变量 `KAEL_REDUCED_MOTION=1` 可关闭监控面板扫光和数值高亮动画。

**移动和缩放弹窗**　在 Git、CPU、GPU 和 Codex 等面板中，按住鼠标左键拖动上边框中部可移动窗口，拖动左右边框或下边框可调整宽度或高度，拖动角落可同时调整宽高。按 `Esc` 可直接关闭从状态栏打开的 Gitoui。

单击 CPU 或 GPU 曲线及其百分比，或在命令面板搜索 `CPU`、`GPU`，打开本机监控。CPU 面板使用系统 Python 的 `python3-psutil` 展示逐核负载、内存、最高温度、封装功耗和进程。GPU 面板按设备显示显存、温度、功耗及可见的 NVIDIA 计算进程或 AMD DRM 进程。数据约每秒刷新，缺失或无权读取的指标显示 `—`。用方向键或 Page Up / Page Down 翻阅，按 `q` 或 `Esc` 退出。

非活动窗口的琥珀色光点表示后台活动，橙红色表示响铃，薄荷绿和红色分别表示 Kael 任务成功和失败。任务结果来自 `kael-tmux task run` 或显式的 `done`、`fail` 事件。进入窗口后通知清除。将 `kaelEffects.statusMotion` 设为 `false` 并重启 Tabby 可恢复原生静态状态栏。

普通模式使用 `kael-borders`，Tabby 的 Sixel 模式使用 `kael-borders-sixel`。启动器自动选择模式，也可在 tmux 外设置 `KAEL_TMUX_MODE=plain|sixel`。恢复会话时使用相同模式。

在会话内运行下列命令检查图像能力和当前窗格。图像构建的第一项应为 `1`；Tabby 客户端应包含 `sixel`。

```sh
kael-tmux display-message -p '#{image_support} #{client_termfeatures} #{allow-passthrough}'
kael-tmux list-panes -F '#{pane_index} #{pane_title} #{pane_current_command}'
```

主配置开启鼠标、焦点事件和闪烁下划线光标。独立边框配置含浮动窗格菜单、进度与发光开关，状态布局和数据采集分别位于 `status.conf` 和 `status.py`。例如在当前窗口运行 `kael-tmux set-window-option @pane-border-glow off` 可关闭发光。[tmux 配置](config/tmux/) · [定制源码与补丁说明](vendor/tmux/README.md)

Bootstrap 会自动构建 tmux。已有系统构建依赖时，也可单独重建，设置 `KAEL_BUILD_JOBS` 可指定并行任务数。

```sh
./vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"
kael-tmux -V
```

## Tabby 桌面终端

运行 `tabby`，默认配置会打开 `/usr/bin/zsh -l`。终端使用 xterm Canvas、固定的 `Tabby Default` 深色配色、下划线光标和 Sixel。Kael 字体提供彩色工具图标及 tmux、Yazi、Neovim 使用的字形，普通字符可由 Liberation Mono 显示。通过 `Ctrl+,` 打开设置。[Tabby 配置](config/tabby/config.yaml)

从文件管理器把文件、图片或目录拖到目标窗格，即可在当前光标处插入本地绝对路径。多选时按拖入顺序用空格分隔，含空格或特殊字符的路径会自动加引号。拖放不会自动按回车，也不会上传文件。已有桌面安装可运行 `./install.sh --only file-drop`，重启 Tabby，并在已有 tmux 会话中运行 `tmux source-file ~/.config/tmux/independent-borders.conf`。

**单击 Codex CLI 输出中的路径**　在 Tabby 中，仅当前台运行 Codex CLI 的本地 Kael tmux 窗格启用此功能。鼠标悬停在路径上会显示 Codex 蓝色下划线和手形指针。单击 `~/Downloads/` 等目录会打开文件管理器，单击 `result.png` 会调用系统默认图片查看器。普通文件在 Neovim 浮窗中打开，`src/main.cpp:128` 会定位到第 128 行。用 `:q` 关闭浮窗。拖动仍可选择文本，网址沿用 Tabby 的打开方式。

普通分屏、带边框的浮动窗格和 tmux 弹窗均支持路径点击。在弹窗中打开文件时，Neovim 会叠在原面板上，退出后返回原面板。最多叠加一层编辑器。相对路径以被点击窗格的当前目录为准。路径需完整显示在同一行，含空格时请用引号或反引号包住。悬停按文本格式识别，单击时才检查文件是否存在。退出 Codex 后恢复原有鼠标行为。普通 Shell、Neovim、Gitoui 和项目与会话面板均不启用路径点击。

已有桌面安装运行 `./install.sh --only path-links` 和 `vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"`。重启 Tabby 并启动新版 Kael tmux 服务。旧服务缺少前台标记，升级后的插件在这些服务中会关闭路径点击。

| 按键 | 操作 |
| --- | --- |
| `Ctrl+Shift+T` / `Ctrl+Shift+W` | 新建／关闭标签页 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 下一个／上一个标签页 |
| `Alt+1` 至 `Alt+0` | 选择第 1 至第 10 个标签页 |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | 复制／粘贴 |
| `Ctrl+Alt+F` / `Ctrl+Shift+P` | 搜索终端输出／打开命令选择器 |
| `Ctrl+Alt+Enter` | 最大化或恢复当前 Tabby 窗格 |

Tabby Canvas 默认启用液态光标。下划线两端平直。移动一两格时光标轻微伸缩。跨行、远距离移动和跨 tmux 分屏时，光标快速接近落点，拖影沿光标轮廓弹性收拢，抵达目标后恢复窗格裁剪。程序可以请求下划线、竖线或方块，启用光标闪烁时采用 1.8 秒呼吸周期。失焦、系统开启减少动态效果、独立全屏编辑器或识别到 Vim 标题时使用原生光标。将 `config.yaml` 中的 `kaelEffects.liquidCursor` 设为 `false` 并重启 Tabby 可单独关闭。

输入文字后，新上屏的字形会泛起约 245 毫秒的微光。中文输入法在选字提交后触发。粘贴和无回显输入不会主动触发，跨行或回显超过 350 毫秒时会跳过。将 `kaelEffects.typingGlow` 设为 `false` 并重启 Tabby 可单独关闭。

回车提交命令时，光标先收缩再舒展，柔光沿命令上方 Starship 信息行的图标和文字笔画从右向左传递，旧光标淡出。空命令只有光标脉冲，`clear` 沿用清屏坠落。支持 Starship 信息行折行，输入的命令和自动建议保持原色。其他可识别的 Shell 提示符只显示光标反馈。将 `kaelEffects.enterFeedback` 设为 `false` 并重启 Tabby 可单独关闭。

Tabby Canvas 中，Neovim 的 `dd`、`2dd`、`dw`、`x` 和可视删除会从可见字符所在位置向右上方散出同色粒子。连续删除时最多同时显示两组粒子。每次的速度、卷曲方向和消散时间略有不同。仅向终端发送删除区域坐标。若 tmux 默认关闭透传且窗格没有单独设置，编辑器会临时为当前窗格开启可见时透传，挂起或退出时恢复。设置 `kaelEffects.deleteFall: false` 可关闭删除动画。

按 Backspace、Delete 或用 Ctrl+U、Ctrl+K、Ctrl+W 删除文字时，字符笔画会在原位散成同色粒子，以不同速度向右飘散，轻微上下摆动并逐渐淡出。只处理终端实际收到、在 400 毫秒内回显的同行删除。Tabby 已占用的快捷键仍按原绑定执行。将 `kaelEffects.deleteFall` 设为 `false` 并重启可单独关闭。

按 Ctrl+L 或提交以单词 `clear` 结尾的行时，可见文字会以原来的前景色坠落，清屏后最多可见 0.6 秒。普通 Tabby 覆盖当前可视区域，Kael tmux 仅覆盖光标所在的分屏。若备用屏幕上的边框信息不完整，则跳过本次动画。当前窗格连续 120 秒无输入后，全屏字符雨仅使用 `SPESBOTspesbot` 中的大小写字母，各列以不同速度竖直落下。[在浏览器中预览屏保](examples/spesbot.html)（本地打开，点击重播）。移动鼠标或打字即可退出，首次按键仍会发送到终端。在 `config.yaml` 中将 `kaelEffects.idleSeconds` 设为 `0` 可关闭屏保，将 `kaelEffects.enabled` 设为 `false` 可关闭清屏、屏保和分屏效果。修改后重启 Tabby。光标拖尾单独设置。

Tabby 首次显示 Kael tmux 会话时（包括 `tmux attach` 和新建并进入会话），一圈草绿色代码字符从终端中心向四角展开，沿途闪动并逐渐还原为原色文字。动画持续 800 毫秒，覆盖标题、分割线和状态栏。按键或点击可跳过，切换窗口与重绘不会重播。在 `kaelEffects` 下设置 `attachReveal: false` 并重启 Tabby 可单独关闭。

Kael tmux 新建活动窗格时，草绿色（`#b1e969`）丝带从分割线铺开，白色流光从左向右扫过 Starship 路径和分支名的字形，扫过后恢复原色。下划线仅出现在输入光标处。双行提示符用 70 毫秒的浅弧过渡到输入行，光迹轻微回弹后收成光标。边框在对侧局部亮起，随后恢复呼吸。动画通常持续 460 毫秒，650 毫秒内再次分屏时缩短到 300 毫秒。小窗格自动减少光丝。Shell 启动较慢时，插件最多等待 1.1 秒，首批文字出现后再同步播放丝带和落笔。[预览极光丝带与落笔](examples/split-motion.html)。开始输入即可跳过。关闭活动窗格时，文字从左到右碎成原色微粒，向右上方飘散。动画持续 520 毫秒，只覆盖原窗格的正文区域。切换焦点时流光在 0.3 秒内逐段点亮边框并避开标题。整圈亮起后，边框在 0.2 秒内轻闪一次，再从最亮处进入 4 秒呼吸周期。调整大小时只有移动的边缘轻微回弹。按 `Ctrl+B` 再按 `z` 切换最大化时，窗格沿纵向弧形轮廓舒展，左右并排时从下向上展开，380 毫秒后铺满工作区。再次操作沿原路径收回，动画中途可直接折返。文字保持原始像素大小，光标随内容移动，底部状态栏不参与缩放。切换 tmux 窗口时，新旧窗口按编号向左或向右同步滑动，耗时 320 毫秒。滑动途中切回原窗口会从当前位置折返。底部状态栏保持原位。切换焦点时，所有窗格的正文对比度和饱和度保持一致。按键或点击会立即结束过渡。

这些效果依赖 Tabby Canvas、Kael 的独立边框和默认状态栏。悬浮和还原使用与 Zoom 相同的 380 毫秒纵向弧形过渡。透明画布保留原始透明度，过渡期间只显示一层文字和光标，状态栏保持可见。拖动、手动缩放或边框不完整时跳过悬浮切换动画。将 `kaelEffects.paneMotion` 设为 `false` 可关闭整组分屏效果。修改后重启 Tabby。

### Tabby 插件

桌面 Bootstrap 安装下表中的插件。启动后可在 **设置 → 插件** 核对。终端装饰插件随标签页加载，调整插件启用状态后重启 Tabby。

| 插件 | 用途 | 使用方法 |
| --- | --- | --- |
| `tabby-background` 2.2.4 | 背景图与界面字体 | 在插件设置添加背景。仓库中的背景列表为空，界面字体设为 SauceCodePro Nerd Font |
| `tabby-cursor-trail` 0.2.1 | 光标拖影 | 默认关闭，可在 **设置 → Cursor trail** 启用 |
| `tabby-highlight` 3.0.0 | 关键词着色与文本替换 | 在设置中查看高亮和替换配置，用 `printf '%s\n' 'ERROR WARN INFO' '错误 警告 信息'` 检查输出。按需选择或调整配置 |
| `tabby-sftp-plus` 3.2.1 | SSH 标签页中的双栏文件管理、上传下载、书签和传输日志 | 当前配置禁用了 `sftp-plus`。启用后重启 Tabby，连接 SSH，在标签页工具栏打开 **SFTP+** |
| `tabby-windy-quick-commands` 2.1.4 | 保存、查找并发送常用命令 | 按 `Ctrl+P` 打开抽屉，先保存 `git status --short` 并发送到当前终端。`Ctrl+Alt+H` 切换快捷键提示 |
| `tabby-sync-output` 1.0.0 | 合并 DEC 2026 同步输出，减少 tmux 重绘时的光标闪动 | 自动应用。启动 `kael-tmux` 后切换窗格即可观察效果 |
| `tabby-tmux-capsule-alignment` 1.0.0 | Canvas 下划线位置、状态栏色块、紧凑窗格边框、细线绘制和光标闪烁 | 自动应用。tmux 边框动画重绘时，光标仍按 Tabby 的闪烁设置工作 |

本地插件代码包含同步输出适配器与帧缓冲器，以及分别处理下划线、状态栏、窗格边框和细线的 Canvas 模块。`quick-cmds` 在禁用名单中，快捷命令由 Windy 插件提供。配置也保存了可选插件的键位，单独安装 AgentDeck 后可用 `Ctrl+L` 聚焦列表，使用兼容的 `tmuxPlugin` 时可用 `Ctrl+Shift+[` 或 `Ctrl+Shift+]` 切换窗口。[插件清单与本地代码](config/tabby/plugins/) · [SFTP+ 说明](https://github.com/10D24D/Tabby-SFTP-Plus) · [Windy Quick Commands 说明](https://github.com/windyy0/tabby-windy-quick-commands)

## 编辑器

### Vim

`vim README.md` 打开文件。配置启用行号、语法着色、文件类型缩进、增量搜索和智能大小写。进入 Vim 后按 `i` 开始编辑，用 `Esc` 返回普通模式，输入 `:wq` 并回车保存退出。输入 `/tmux` 搜索，再用 `n` 跳到下一处。只想退出并丢弃未保存的修改时，用 `:q!`。[Vim 配置](config/vim/vimrc)

### Neovim 与 LazyVim

在 `PATH` 中准备带 LuaJIT 的 **Neovim 0.12+** 和 **Tree-sitter CLI 0.26.1+**。插件首次安装需要访问 GitHub，解析器构建需要 C 编译器。

```sh
nvim --version
tree-sitter --version
nvim .
```

在 Neovim 中用 `:Lazy` 查看插件安装状态，`:checkhealth` 查看依赖，`:Mason` 查看语言工具。需要使用锁文件中的版本时运行 `:Lazy restore`。项目启用了 C/C++、Python 和 mini.surround 扩展。已有的 `clangd`、`pyright-langserver`、`lua-language-server` 和 `ruff` 可直接复用，Mason 提供缺少的工具。C/C++、Lua、Python 分别使用 clang-format、StyLua 与 Ruff 格式化。

| 按键或命令 | 操作 |
| --- | --- |
| `Space e` | 打开项目根目录文件树 |
| `Space Space` / `Space s g` | 按文件名查找／搜索项目文本 |
| `gd` / `K` | 跳到定义／查看悬浮信息，需已附加对应的语言服务器 |
| `Space c f` | 格式化当前文件或选区 |
| `Space g g` / `Space g G` | 通过 Gitoui 查看 Git 根目录／当前工作目录，需安装 `gitoui` |
| `Space` 后稍等 | 查看 Which-key 提示 |

Kael 使用 Catppuccin Mocha 的定制配色，定制 Lualine、Snacks、Blink、Which-key 和 Bufferline 的图标与间距。Lualine 的插入模式使用 `#6cde6c`，命令行模式使用 `#5cd9aa`。`:` 输入框的边框、标题、图标和补全列表的匹配字符也使用该蓝绿色。在 tmux 中切换编辑模式时，Neovim 会同步 Lualine 模式区的背景色，挂起或退出时清除该颜色。对已有的自定义 LazyVim，部署会提供状态栏扩展、tmux 配色同步、图标清单和 Gitoui 快捷键。较旧的 Neovim 加载本项目入口时使用 `~/.vimrc`。原有受管的 `init.vim` 通过 `kael-init.vim` 转入 Lua 配置。[Neovim 配置与锁文件](config/nvim/) · [Vim 入口](config/vim/) · [LazyVim 按键](https://www.lazyvim.org/keymaps)

| 配置文件 | 用途 |
| --- | --- |
| `init.lua`、`lua/config/lazy.lua` | 检查 Neovim 版本，安装并加载 lazy.nvim、LazyVim 及扩展 |
| `lua/config/options.lua` | 启用自动格式化，隐藏空闲命令行，将已有的 Mason 可执行目录加入 `PATH` |
| `lua/plugins/appearance.lua`、`editor.lua` | 调整主题、光标动画、语言服务器和格式化器 |
| `lua/plugins/markdown.lua` | 配置 Markdown 渲染、编辑、表格和浏览器预览 |
| `lua/plugins/kael-statusline.lua`、`lua/kael/statusline-icons.json` | 自定义状态栏和选择器等界面的图标、间距与文件类型字形 |
| `lua/kael/tmux-statusline.lua` | 将 Lualine 的当前模式色同步到所在的 tmux 窗格 |
| `lua/plugins/gitoui.lua`、`lazy-lock.json` | 配置 Gitoui 启动方式与快捷键，记录插件版本 |

### LazyVim 插件速查

下表覆盖 [插件锁文件](config/nvim/lazy-lock.json)的直接条目。按 `Space` 开始的组合键在普通模式下依次按下，语言功能随当前文件类型和已安装的工具启用。

| 插件 | 用途 | 使用入口 |
| --- | --- | --- |
| LazyVim | 编辑器预设与语言扩展 | `:LazyExtras` 查看可用扩展 |
| lazy.nvim | 加载插件、管理版本 | `:Lazy` 查看插件，`:Lazy restore` 对齐锁文件 |
| snacks.nvim | 启动页、文件树、搜索、终端等小工具 | `Space e` 打开文件树，`Space s g` 搜索文本 |
| lualine.nvim | 模式、文件、Git 等状态信息 | 观察底部状态栏。Kael 添加文件类型字形和时钟 |
| bufferline.nvim | 显示缓冲区标签 | `[b` 和 `]b` 切换缓冲区 |
| catppuccin | 当前 Mocha 主题 | `:colorscheme catppuccin-mocha` |
| tokyonight.nvim | 备选主题和首次引导的主题候选 | `:colorscheme tokyonight` |
| smear-cursor.nvim | 移动时平滑光标动画 | 普通模式移动光标即可看到效果 |
| which-key.nvim | 显示多键指令提示 | 按 `Space` 后稍等 |
| noice.nvim | 命令行 UI 与消息记录 | `:Noice history` 查看消息 |
| nui.nvim | 为 Noice 等插件提供弹窗组件 | 在 Noice 命令行或弹窗中使用 |
| plenary.nvim | 供其他插件复用的 Lua 工具库 | 用 `:Lazy` 检查是否安装 |
| mini.icons | 文件、目录和类型图标 | 在文件树或文件选择器中查看图标 |
| blink.cmp | 插入模式补全 | 输入代码时查看候选，`Ctrl+Space` 可手动触发 |
| friendly-snippets | 提供文件类型对应的片段 | 在补全菜单中选择片段 |
| mini.ai | 扩展 Vim 文本对象 | 用 `viq` 选中最近的引号内容 |
| mini.pairs | 自动配对括号和引号 | 插入模式输入 `(`，自动补出 `)` |
| mini.surround | 添加、删除和替换环绕符号 | 用 `gsaiw"` 为当前单词加双引号 |
| ts-comments.nvim | 按语法上下文选择注释格式 | `gcc` 切换当前行注释 |
| flash.nvim | 跳到屏幕上的匹配位置 | 按 `s` 后输入目标文本，再按提示字母跳转 |
| grug-far.nvim | 项目搜索与替换 | `Space s r` 打开界面，先核对匹配结果再替换 |
| gitsigns.nvim | 在边栏标记 Git 改动 | `]h` / `[h` 跳到下一处／上一处改动 |
| trouble.nvim | 汇总诊断与列表 | `Space x x` 打开诊断面板 |
| todo-comments.nvim | 标记并检索 TODO、FIXME 等注释 | `Space s t` 打开 TODO 选择器 |
| persistence.nvim | 保存和恢复编辑会话 | `Space q s` 恢复当前目录的会话 |
| md-render.nvim | 在 Neovim 中实时预览 Markdown。Tabby 下通过 Sixel 显示图片，需要 FFmpeg 和 Chafa。Mermaid 还需要 `mmdc` | `Space m s` 打开右侧预览，切到预览窗口后按 `Ctrl+w c` 关闭，`Space m v` 切换当前窗口的源码和预览 |
| markdown.nvim | 编辑列表和任务，按标题导航 | `Space m n` 续写列表，`Space m x` 勾选任务，`Space m o` 打开目录 |
| mkdnflow.nvim | 编辑表格，跟随笔记链接 | `Space m t f` 对齐表格，`Space m t r` 加行，`Space m t c` 加列，`Space m l` 跟随笔记链接 |
| markdown-preview.nvim | 在浏览器中实时预览 Markdown | `Space m p` 切换预览，安装预览依赖需要 Node.js 和 npm |
| nvim-treesitter | 解析代码语法树 | `:TSInstall lua` 安装 Lua 解析器 |
| nvim-treesitter-textobjects | 用语法树选中结构化代码 | 已安装解析器时，用 `]f` 跳到下一个函数起点 |
| nvim-ts-autotag | 自动闭合和同步重命名标签 | 在支持的文件中输入 `<div>` 观察成对标签 |
| nvim-lspconfig | 配置语言服务器 | 打开源文件后运行 `:checkhealth vim.lsp` |
| mason.nvim | 管理语言工具 | `:Mason` 查看安装情况 |
| mason-lspconfig.nvim | 将 Mason 的语言服务器接入 Neovim | 在 `:Mason` 确认工具已装，再通过 LSP 健康检查确认附加 |
| clangd_extensions.nvim | clangd 的附加功能 | 连接 clangd 后，用 `:ClangdSwitchSourceHeader` 切换源文件与头文件 |
| lazydev.nvim | 为 Lua 配置提供 Neovim API 类型信息 | 编辑 Lua 配置时，输入 `vim.api.` 查看补全 |
| venv-selector.nvim | 切换 Python 虚拟环境 | 打开 Python 文件后运行 `:VenvSelect` |
| conform.nvim | 调用格式化工具 | `:ConformInfo` 查看文件对应的格式化器 |
| nvim-lint | 调用外部 lint 工具并展示诊断 | 编辑已配置的文件类型后，用 `Space c d` 查看当前行诊断 |

Markdown 分屏使用本机 KaTeX 渲染公式。支持 `$...$`、`\(...\)`、`$$...$$`、`\[...\]`、`math` 代码围栏和 `equation`、`align`、`gather` 等 LaTeX 环境。公式图像通过 Neovim 的图形通道显示，渲染器复用本机 Mermaid CLI 安装中的 KaTeX 和 Puppeteer。

## Git 与 Gitoui

### Git 操作

在仓库根目录运行下列命令，依次查看工作区、未暂存改动、已暂存改动和提交历史。`git-local` 始终从 Kael 仓库运行 Git，并支持仓库已有的 `.git-kael` 元数据目录。

```sh
git status --short
git diff
git diff --cached
git log --oneline --graph --decorate -15
./git-local status --short
```

编辑文件后，用 `git add -- README.md README_en.md` 暂存这两份文档，再用 `git diff --cached` 核对，最后运行 `git commit -m "docs: update the manual"` 保存提交。请按实际编辑范围选择文件。[仓库 Git 入口](git-local)

### 安装和使用 Gitoui

Gitoui 是终端 Git 客户端，适合查看分支与提交图、比较文件改动和处理冲突。配置默认使用 `kael-tmux` 主题、自动选择图形后端、增强并排差异与三栏冲突视图。Bootstrap 默认构建 0.5.5 版本；安装后可运行：

```sh
gitoui --version
gitoui --graph-renderer ascii -n 100
```

安装路径为 `${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/gitoui`。Kael Zsh 会优先使用这个带补丁的版本；可用 `type -a gitoui` 检查实际执行路径。配置关闭 Gitoui 的自动更新检查，因为官方更新会安装未带本地补丁的二进制文件。只重建 Gitoui 时运行 `./vendor/gitoui/build.sh`。Tabby 可运行 `gitoui --graph-renderer sixel`，默认的 `auto` 会自行选择。LazyVim 的 Gitoui 快捷键会在兼容的 tmux 会话中按图像能力选择渲染器并打开新窗口，其他会话使用 Snacks 终端与文本图。

| 要做什么 | 操作 |
| --- | --- |
| 审查一次提交 | 在提交列表用方向键选中提交并按 `Enter`，再选中一个文件按 `Enter` 查看差异 |
| 浏览分支与搜索提交 | `Tab` 打开引用面板，`f` 打开搜索 |
| 查看并暂存工作区改动 | 在提交列表首行的未提交改动上按 `Enter`。用方向键浏览，`a` 暂存所选文件，`u` 从已暂存面板撤回 |
| 编辑提交消息 | 核对已暂存的文件后，按 `w` 打开提交消息编辑器，`Ctrl+Enter` 或 `Ctrl+S` 提交 |
| 查看帮助或返回 | `?` 查看当前按键，`Esc` 返回，`q` 退出主视图 |

构建脚本校验 Gitoui 0.5.5 源码包、固定 Cargo 依赖并应用本地补丁。`sixel-node-aspect` 校正节点比例，`tabby-sixel-and-smooth-graph` 调整 Tabby 的 Sixel 与平滑连线，`terminal-graph-antialiasing` 改善绘图边缘，`compact-footer` 缩短底栏，`utf8-dialog-input` 修复标签名和其他对话框输入的 UTF‑8 光标处理。[Gitoui 配置](config/gitoui/) · [构建脚本与补丁](vendor/gitoui/)

### Kael 提交工作区

主列表顶部用两行显示路径、提交位置、工作区概况和列名。右侧字标随宽度收缩，窄屏优先保留路径。列表、侧栏与浮窗沿用终端背景，保留选中行和差异块的局部底色。导航时箭头跟随当前提交，保留原标记颜色。Tabby Canvas 会加粗绘制分支图标与提交标记。

在提交列表按 `Ctrl+P` 打开命令面板。输入中文或英文关键词，方向键选择，`Enter` 执行，`Ctrl+U` 清空，`Esc` 返回。输入搜索词、编辑提交消息或使用集成终端时原有输入优先。命令按当前视图筛选，最近使用的五项在本次工作区中优先显示。重置、删除分支和带强制选项的分支推送在原有对话框后还有一次确认。核对目标后按 `Y` 继续，按 `N` 或 `Esc` 取消。

| 按键或鼠标操作 | 用途 |
| --- | --- |
| `F2` / `F3` | 切换引用栏和详情栏。180 列起默认三栏，130–179 列默认显示提交图与详情，窄窗口默认单栏 |
| `F4` / `F5` | 聚焦或恢复提交图 / 打开提交详情浮窗。拖动分栏内侧边缘调整宽度，双击边缘复位 |
| `F6` | 查看日期分组。连续的同日线性提交可以展开，选中记录按 `Enter` 定位 |
| `F7` | 从所选提交聚焦第一父链，`Tab` 切换全部祖先。按 `Enter` 定位、`F5` 查看详情、`d` 看差异 |
| `F9` | 组合搜索，按 `Enter` 查询，再按一次定位。`/` 修改条件，输入时用 `Ctrl+S` 保存、`Ctrl+R` 轮换当前会话保存的条件 |
| `F10` | 打开仓库管理，`Tab` / `Shift+Tab` 切换分支、Reflog、Stash 和 Worktree。`/` 筛选，`r` 刷新 |
| `Alt+←` / `Alt+→` | 在提交列表、提交详情、单文件历史 Diff、文件历史和 Blame 间后退或前进，当前会话最多保留 128 个位置 |
| `F8` | 查看最近 90 天的本地 Git 历史、贡献日历和增删趋势。左右键切换文件修改频率、作者提交量与分支最近提交日期。语言占比按当前跟踪的文件扩展名统计 |
| `/` 或 `f` | 搜索提交。单击作者查看该作者的提交，单击 SHA 复制完整哈希 |
| Author history | 在已加载的历史中按邮箱查看作者概览、提交热力图和分支图。按 `H` 或点击范围标签切换近 30 天与全部历史，`←` / `→` 翻页，悬停方格查看当天提交数并高亮对应的星期。宽屏可悬停条形图查看该星期的提交数和活跃天数。搜索和合并筛选仅影响列表。图中连线可跨越被过滤的提交。按 `/` 搜索标题或 SHA，`Tab` 隐藏或显示合并提交，`Enter` 定位，`F5` 定位并查看详情。搜索时按 `Esc` 清除搜索，再按一次关闭 |
| 提交列表鼠标操作 | 单击选中，双击与第一父提交比较。右键提交、分支或标签打开对应菜单，左侧引用栏也支持右键。组合徽标 `topic\|origin` 的两侧分别操作本地和远程分支。用鼠标或 ↑↓ 和 Enter 选择，Esc 或点击外部关闭。推送标签的目标为 `origin` |
| 单击 Diff 最右侧色条 | 跳到相应改动。绿、红、黄分别表示新增、删除和同一位置的增删，紫色表示冲突。按住 `Ctrl` 拖选代码可排除行号和相邻栏 |
| `Tab` | 在 Diff 中切换布局。在工作区的合并 Diff 中左右键聚焦修改块，按 `Enter` 暂存或撤回，操作会更改 Git 暂存区 |

顶部按空间显示当前分支、相对上游的领先 / 落后数量、工作区状态和本地 `FETCH_HEAD` 更新时间。长列表右侧的细轨道用绿色标记当前位置，金色标记搜索命中。悬停时显示 HEAD、蓝色标签与紫色合并标记，顶部空间足够时还会预览目标序号及短哈希。单击跳转，按住拖动可到达首尾提交。窄屏和短列表自动隐藏轨道。

**组合搜索** 在已加载提交中匹配标题、哈希、作者名或邮箱。分支和路径条件使用本地 Git 历史，日期按作者时间计算。示例为 `author:Kael type:fix since:30d branch:main path:"src/demo file.py"`。支持 `since:YYYY-MM-DD` 和 `is:merge`、`is:tag`、`is:pushed`、`is:unpushed`。路径按字面匹配，保存的条件只在当前会话有效。

**文件审查** 在 `F5` 详情中选中文件，按 `T` 浏览该次变更的文件树，`←` 返回上级，`H` 查看从 HEAD 跟踪重命名的文件历史，`B` 查看选中版本的行归属。文件历史中按 `v` 只读预览不超过 2 MiB 的文本，`b` 查看该版本的 Blame，在两个版本上分别按 `Space` 比较。Diff 会独立标出一行中的多处修改，超长行回退到整段高亮。

**仓库管理** 默认只读取本地数据。分支页的 `merged` 表示 HEAD 可达，`stale` 表示未合并且超过 90 天没有新提交。按 `Space` 在会话内置顶，`s` 切换，`c` 比较 HEAD，`m` 合并，`n` 新建，`R` 重命名，`d` 删除。Reflog 展示 HEAD 最近 2000 条记录，`c` 比较，`n` 从记录创建分支。Stash 用 `Enter` 预览、`s` 新建、`a` 应用、`p` 弹出、`d` 删除。Worktree 用 `Enter` 切换、`a` 新建、`d` 移除。移除仅对干净、未锁定且非当前的附加工作树开放。

Author History 默认大小为 124 列 × 36 行，随终端可用空间收缩。按 `F4` 最大化或还原。未在搜索时，按 `+` / `-` 缩放，`0` 重置尺寸。也可拖动右下角的 `◢`，面板保持居中。

Git 标签沿用目标提交在分支图中的节点颜色。Author History 隐藏分支名，每行依次紧排 Git 标签、提交类型和标题。缺少标签或类型时不留空位。References 中的本地分支和标签使用相同图标，远端分支根据本地配置的拉取地址显示 GitHub 或 GitLab 描线图标，无法识别时显示云朵。

Tabby Canvas 将提交消息前的分支和标签绘制为分段徽章，左侧显示彩色图标，右侧名称沿用所在行的背景。当前分支使用同色描边和粗体名称。徽章与 `FEAT` 等提交类型标记等高，上下留白一致。长名称在徽章内省略。

提交列表和 Author History 使用圆角徽章标识 `feat`、`fix`、`perf`、`refactor`、`docs`、`test`、`chore` 和 `ui`。标题中的作用域和 `!` 会保留，选中行的徽章使用亮色底。

提交图显示 HEAD、合并、标签和未提交状态。选中提交时，分支线宽保持不变，节点显示同色外环（字符模式为 `◎`）。其他分支的线条、节点和提交消息变淡。发布标记依据本地远端跟踪引用，`↑ local` 表示只在本地分支可达，`● remote` 表示可从远端跟踪引用到达，`unknown` 表示未能判断。每组可达性最多索引 50,000 条。统计按需读取，不会自动执行 fetch。可在命令面板中刷新本地统计。编辑器入口打开工作树中的文件，历史版本仅用于差异比较。

用 `KAEL_REDUCED_MOTION=1 gitoui` 减少动效，用 `KAEL_GITOUI_CLASSIC=1 gitoui` 启动原生列表布局。修改 [工作区模块](vendor/gitoui/kael/) 或 [集成补丁](vendor/gitoui/kael-workspace.patch) 后需运行 `./vendor/gitoui/build.sh`。用 `python3 tests/gitoui-interaction.py "$(command -v gitoui)"` 在隔离仓库和临时 tmux 服务中验证交互。

## Codex CLI

Codex CLI 在当前工作目录中处理代码任务。首次运行前登录，在仓库中启动会话。

```sh
codex --version
codex login
codex login status
codex
```

可从「列出这个仓库的安装入口，并解释桌面和无桌面模式的区别」开始。之后用 `codex resume` 选择一个历史会话，或用 `codex resume --last` 继续当前目录最近的会话。用 `codex -i /path/to/image.png` 附加本地图片，先把示例路径改为实际文件。

| 集成 | 用途与操作 |
| --- | --- |
| Codex 配置 | 部署到 `${CODEX_HOME:-$HOME/.codex}/config.toml`。侧栏默认占 49% 宽度。随仓库提供 Ada 主题、`gpt-6.2-sol` 和 `xhigh` 推理设置，模型可用性取决于登录账户 |
| Ada 状态栏提供器 | 沿用终端背景，Python MCP 提供器显示当前模型、推理强度、可用的周额度和上下文余量，以及 Git 改动。模型名采用香槟金渐变，版本数字加粗。Tabby Canvas 按百分比绘制带亮色端点的圆角进度条，变化的数字在 300 毫秒内滚动。系统开启减少动态效果时直接更新数字 |
| Tabby Canvas 界面 | Ada 深色主题下，输入框、菜单和选项沿用终端背景。历史提问使用 20% 不透明度的黑色背景，会话中的权限请求面板使用 15%。输入框仅保留下边线，选中行使用半透明蓝色，当前标签带下划线。更新插件后需重启 Tabby |
| 启动方式 | KaelTerminal 的 Zsh 默认优先使用 `~/.local/bin/codex`。安装后重开终端或执行 `exec zsh -l`，用 `command -v codex` 和 `codex --version` 检查路径与版本 |

[Codex 配置与状态栏](config/codex/)

### Codex 图片与会话恢复

在 Tabby 的 `kael-borders-sixel` 窗格里，Zsh 会将 `codex` 映射到 `codex-sixel`。启动器检查字符像素尺寸和 Sixel 支持，随后由官方 CLI 接管前台进程。运行 `codex-sixel --check` 可检查终端并显示红绿测试条。普通终端、非交互命令和 `--no-alt-screen` 沿用官方启动方式。用 `command codex` 可绕过别名。

单击 Codex 的 Sixel 图片可用系统默认查看器打开原图。Tabby 只读查询本机 Codex 最近 12 条未归档会话，最多比较 48 个候选文件。匹配依据是画面和比例，无法保证识别正确。找不到可靠匹配、查询超时或打开原图失败时，改用私有临时 PNG 预览，计划在 10 分钟后清理。要指定确切文件，可直接单击文字路径。

`codex resume --last`、`codex resume <UUID>` 和会话面板会检查写入锁。在同一 tmux 服务中定位到持锁的前台进程时，切换到对应窗格。共享后台服务的锁交给官方 CLI 处理。任务执行期间，若官方客户端提供 `Run in background`，可按 `Ctrl+C` 后选择它。启动器不强制覆盖 `tui.alternate_screen`。

桌面完整安装会安装 `python3-pil`。已有 Kael 桌面环境可运行以下命令，然后重启 Tabby 并打开新 Zsh。缺少 Pillow 时仍能打开预览图。

```sh
./install.sh --only codex-sessions
./install.sh --only path-links
```

## 任务与笔记

### Tudo

Tudo 提供多列表待办和独立的 Markdown 笔记本。Bootstrap 默认下载并校验官方 1.1.0 预编译包，安装到 Kael 的 `bin/tudo`。已有配置若使用 `kael-tmux` 主题，Bootstrap 会在部署时先备份，再改为官方支持的 `catppuccin-mocha`。`./install.sh rollback` 可恢复旧配置；旧主题需要配套的补丁构建版。首次运行时选择本机数据目录。

```sh
tudo --version
tudo
```

| 按键 | 操作 |
| --- | --- |
| `1` / `2` | 切换任务／笔记标签页 |
| `Tab`、方向键 | 切换面板、选择条目 |
| `a`、`Space` | 在任务页添加任务、切换完成状态 |
| `n`、`Ctrl+S` | 编辑任务备注并保存。在笔记页用 `Enter` 编辑选中的笔记 |
| `/` | 搜索条目 |
| `T`、`S` | 选择主题、查看应用设置与数据位置 |
| `?`、`q` | 查看当前标签页帮助、退出 |

官方预编译包不含仓库的 Kael 主题和光标补丁。需要这些改动时，可用 Rust 和 Cargo **1.95+** 运行 `./vendor/tudo/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tudo"` 覆盖默认程序，然后使用 `TUDO_THEME=kael-tmux tudo`。再次运行 Bootstrap 会恢复官方包。Tudo 将列表和笔记分别保存为 JSON 和 Markdown，通过 `S` 可查看配置与存储路径。[构建脚本与补丁](vendor/tudo/) · [Tudo 使用指南](https://github.com/jolleyDesign/tudo)

## 系统工具与运行时

| 工具 | 示例 | 用途 |
| --- | --- | --- |
| btop | `btop`，按 `Esc` 打开菜单，按 `q` 退出 | 查看 CPU、内存、网络、磁盘与进程。配置启用鼠标、进程树和同步刷新，默认每 2 秒更新 |
| dust | `dust -d 2 .` | 按空间占用查看当前目录，逐层定位占用较大的路径 |
| Node.js / npm | `node --version`、`npm --version` | JavaScript 运行时和包管理器。Bootstrap 以 `npm ci` 还原 Tabby 插件依赖 |
| Python | `python3 --version` | 运行配置部署、状态栏和图标脚本 |
| Conda | `conda env list`、`conda activate base`、`conda deactivate` | 管理已有 Anaconda 环境。Zsh 在 `~/anaconda3/bin/conda` 存在时加载初始化 |
| Fontconfig | `fc-match 'Kael Starship Prompt Icons'`、`fc-cache -f` | 检查终端所用字体并刷新缓存 |
| Xclip / wl-clipboard | `xclip -selection clipboard -o`、`wl-paste` | 分别在 X11 与 Wayland 读取剪贴板。由桌面安装提供 |
| ncurses / terminfo | `tic -V`、`infocmp xterm-256color` | 检查终端能力描述 |

### 启动与状态刷新

默认保留 Conda 的自动激活设置。如果希望新终端按需激活环境，在 `~/.zshrc` 的 Kael 托管块之前加入 `export KAEL_CONDA_INIT=lazy`。新 Shell 仍继承已激活的环境。没有继承环境时，运行 `conda activate base` 或指定环境名即可。

Zsh 在 `$XDG_CACHE_HOME/kael-terminal`（默认 `~/.cache/kael-terminal`）缓存工具初始化脚本和系统图标。tmux 在收到状态请求时启动本机采集进程，闲置 15 秒后退出。多个窗格共用采样结果，CPU 和 GPU 数值可能晚一次刷新显示。慢仓库的 Git 状态最多缓存 5 秒，悬停详情仍会实时查询。

系统依赖还包括 APT、证书包与 curl、tar/unzip/xz、校验工具、C 编译器、Autoconf、Automake、Bison、pkg-config、patch 以及 libevent、ncurses、zlib、libpng 的开发包。需要检查构建环境时可运行 `cc --version`、`pkg-config --modversion libevent` 或 `./bootstrap.sh --dry-run`。[btop 配置](config/btop/btop.conf) · [系统依赖声明](bootstrap.sh)

## 配置与维护

### 配置位置

下表使用默认目录。部署接受 `XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`XDG_STATE_HOME`、`XDG_CACHE_HOME`；Zsh 入口跟随 `ZDOTDIR`，Codex 和 Tabby 可分别使用 `CODEX_HOME`、`TABBY_CONFIG_DIRECTORY`，Atuin 配置路径优先取 `ATUIN_CONFIG_DIR`，其次取 `ATUIN_HOME`。

| 模块 | 仓库入口 | 默认部署位置 |
| --- | --- | --- |
| Zsh | [config/zsh/](config/zsh/) | `~/.zshrc` 加载 `~/.config/kael-terminal/terminal-tools.zsh`，个人设置写入同目录的 `local.zsh` |
| Starship / Atuin | [starship](config/starship/) · [atuin](config/atuin/) | `~/.config/starship.toml`、`~/.config/starship/git-host.py`、`~/.atuin/config.toml` |
| tmux | [config/tmux/](config/tmux/) · [启动器](bin/kael-tmux) | `~/.tmux.conf`、`~/.config/tmux/`、`~/.local/share/kael-terminal/bin/kael-tmux` |
| Tabby | [config/tabby/](config/tabby/) | `~/.config/tabby/config.yaml` 和 `~/.config/tabby/plugins/`，包含插件链接 |
| Vim / Neovim | [vim](config/vim/) · [nvim](config/nvim/) | `~/.vimrc`、`~/.config/nvim/` |
| Yazi / Glow / btop | [yazi](config/yazi/) · [glow](config/glow/) · [btop](config/btop/) | `~/.config/` 下各自的应用目录 |
| ouch | [下载清单](libexec/releases.tsv) · [Yazi 插件配置](config/yazi/plugin-settings/ouch/) | `~/.local/share/kael-terminal/bin/ouch`，补全和手册位于同一 Kael 数据目录的 `share/` 下 |
| Codex | [config/codex/](config/codex/) | `~/.codex/config.toml`、`~/.codex/statusline/ada-usage-statusline/statusline.py` |
| Gitoui | [config/gitoui/](config/gitoui/) | `~/.config/gitoui/` |
| SSHub | [config/sshub/](config/sshub/) | `~/.local/share/sshub/profiles/default/`，设置 `SSHUB_CONFIG_DIR` 可指定配置目录 |
| 字体 | [fonts/](fonts/) | `~/.local/share/fonts/kael-terminal/`，由桌面部署写入 |
| 安装与备份 | [bootstrap.sh](bootstrap.sh) · [install.sh](install.sh) · [deploy.py](libexec/deploy.py) | `~/.local/share/kael-terminal/{bin,opt}`、`~/.cache/kael-terminal/downloads/`、`~/.local/state/kael-terminal/backups/` |

### 字体与资源生成

无需构建即可使用随桌面部署提供的字体。**Kael Starship Prompt Icons** 包含工具图标、闪电字形及 tmux、Yazi 和 Neovim 所需的符号。警告符号 `⚠️` 交给普通文字字体链回退显示；Liberation Mono 本身不包含该字形。**SauceCodePro Nerd Font Mono** 提供常规和粗体的等宽 Nerd Font 字形，也是部分生成脚本的来源。**Liberation Mono** 是 Tabby 的普通字符后备字体。

如果要改字形，准备 Python 3.11 或更新版本，在虚拟环境中用 `python -m pip install fonttools` 安装依赖。写入仓库字体的脚本执行后，用 `git status --short` 检查生成内容，再重新部署字体并重开终端。

| 脚本 | 用法 | 输出 |
| --- | --- | --- |
| [build-terminal-icons.py](libexec/build-terminal-icons.py) | `python3 libexec/build-terminal-icons.py /tmp/kael-font-preview` | 向指定目录生成补充闪电等符号的常规与粗体字库；警告符号由普通文字字体链回退显示 |
| [size-starship-monochrome-icons.py](libexec/size-starship-monochrome-icons.py) | `python3 libexec/size-starship-monochrome-icons.py` | 按 Starship 配置将单色图标调整到参考大小，更新仓库字体 |
| [build-yazi-icons.py](libexec/build-yazi-icons.py) | `python3 libexec/build-yazi-icons.py /path/to/yazi/yazi-config/preset` | 从 Yazi 的 preset 生成配套字体、明暗图标配置和 Lua 别名 |
| [build-nvim-statusline-icons.py](libexec/build-nvim-statusline-icons.py) | 安装 Neovim 和 LazyVim 插件后，运行 `python3 libexec/build-nvim-statusline-icons.py`。用 `--help` 查看如何指定插件路径 | 读取 mini.icons 和 Which-key，更新仓库字体与 Neovim 图标清单 |

图标来源、码位和校验值见 [Starship 图标清单](config/starship/icon-sources.json)。

### 更新、检查与回滚

在原来的 Git 克隆目录中运行 [update.sh](update.sh)。旧版用户若还没有此脚本，先执行一次 `git pull --ff-only`。以后每次发布后运行 `./update.sh` 即可。

```sh
./update.sh --dry-run
./update.sh
```

脚本从当前分支跟踪的上游获取更新，仅允许快进。预览会获取 Git 对象，在临时目录中检查新版本，保留工作树和已安装文件。工作树有改动或分支分叉时，脚本停止。已手动拉取或要测试工作树时用 `./update.sh --local` 跳过 Git 同步。只更新配置可加 `--config-only`。

更新沿用上次部署的终端和无桌面设置，可用 `--terminal=tabby` 或 `--headless` 指定模式。仅部署配置的用户继续只更新配置。完整安装会复用工具缓存，按构建文件变化分别重建 tmux、Gitoui 和 SSHub。旧版缺少构建记录时，首次更新可能重建这些组件。增量更新跳过 APT 和系统 Tabby 软件包。

更新会检查已运行的 `kael-borders` 和 `kael-borders-sixel` 服务。即使磁盘文件已是最新版，也会补齐 MEM 和 DSK 的左右键入口，以及内存、磁盘、负载、主机和时钟的悬停配置。已有绑定和悬停开关保持不变。若提示“未热加载”，请先合并提示中的本地改动，再运行 `./update.sh --local`。

旧版服务可以立即使用新增点击入口。若提示服务仍在运行旧版 tmux，请先保存工作，等该服务的所有会话正常结束后再启动。仅断开重连不会加载新的悬停代码。只部署配置的用户若缺少新版二进制，可运行 `vendor/tmux/build.sh "${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal/bin/tmux"`。Tabby 的渐变和进度条绘制插件在重启 Tabby 后加载。

1. 查看输出中的“保留本地修改”。脚本按文件比较上次部署的指纹，保留本地改动和用户删除的文件。若上游也修改了同一文件，请手动合并。旧版会从备份清单恢复部署记录。回滚仅处理配置、字体、链接和部署记录，Git 分支和二进制版本保持不变。
2. 用 `./install.sh doctor` 检查部署，重开应用或运行 `exec zsh -l` 加载新的 Shell 配置。已有 tmux 会话可在会话内运行 `kael-tmux source-file "${XDG_CONFIG_HOME:-$HOME/.config}/tmux/independent-borders.conf"` 重读配置。重编 tmux 后，新服务进程才会加载新二进制。
3. 需要撤销部署时先运行 `./install.sh rollback --dry-run`，确认后运行 `./install.sh rollback`。回滚按最近一份尚未恢复的备份处理被更新或创建的文件、字体与链接。系统软件包和应用数据按各自的方式管理。若配置在部署后被编辑过，先保存这些编辑，再用 `./install.sh rollback --force` 恢复备份。

### 卸载

在原仓库运行 `./uninstall.sh --dry-run` 查看计划，运行 `./uninstall.sh` 一键卸载。脚本按部署记录恢复原文件，移除新增的托管文件和完整安装的专用工具及下载缓存。保留用户后改的配置、历史备份、账户数据、系统软件包与仓库。修改过的 `.zshrc` 只移除能准确识别的 Kael 片段。卸载后重开终端。

### 常见问题

| 现象 | 检查方法 |
| --- | --- |
| 新命令找不到 | 用 `./install.sh doctor` 查看安装路径，执行 `exec zsh -l` 后用 `command -v 工具名` 确认。Neovim 需单独检查版本 |
| 找不到 tmux 会话 | 从启动会话时的终端运行 `kael-tmux list-sessions`，或在 tmux 外用原来的 `KAEL_TMUX_MODE` 选择对应套接字。可用 `KAEL_TMUX_BIN` 指向兼容构建 |
| 图标缺失或边框错位 | 用 `fc-match 'Kael Starship Prompt Icons'` 确认字体。Tabby 检查 xterm Canvas 与本地边框插件。修改后重启终端 |
| Gitoui 图片只显示文本或不可用 | 在 tmux 中查询 `#{image_support}`、`#{client_termfeatures}`；Tabby 应有 `sixel`。Gitoui 可用 `--graph-renderer ascii` 查看文本图 |
| Neovim 未加载 LazyVim 或语言功能 | 检查 `nvim --version`、`tree-sitter --version`、`:Lazy`、`:checkhealth` 和 `:Mason`。有自定义 Neovim 配置时先检查部署预览 |
| Tabby 第三方插件缺失 | 退出 Tabby 后运行桌面 `./bootstrap.sh`，再用 `./install.sh doctor` 检查链接与插件文件 |
| TUI 收不到某个组合键 | 在 Tabby **设置 → 快捷键**检查按键是否已绑定。例如 Tabby 用 `Ctrl+Alt+Space` 切换窗口显示，tmux 用 `Ctrl+S` 向下分屏。调整冲突项后再试 |
| 下载校验失败 | 检查网络和下载地址，确认架构及清单中的 SHA-256 后重试。已校验的缓存包会复用 |

## 许可证

项目自有代码与配置按 MIT 许可证发布。随仓库分发的第三方材料适用各自的许可。[MIT 许可证](LICENSE) · [tmux 许可](vendor/tmux/COPYING) · [SauceCodePro Nerd Font 许可](fonts/SauceCodeProNF/LICENSE.txt) · [图标来源](config/starship/icon-sources.json)
