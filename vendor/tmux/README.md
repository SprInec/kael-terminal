# 定制 tmux

`independent-borders.tar.gz` 是本机使用的独立边框源码快照。源码来自 tmux 的独立边框 PR，提交为 `acbcff8b41ca9b8d92c2cc83da0a6592e00115da`。源码许可随档案提供，并在此附上 `COPYING`。 [上游 PR #5433](https://github.com/tmux/tmux/pull/5433)

`kael.patch` 从本机的传输进度版与原始快照比对生成，包含边框发光、进度、图像相关游标和绘制修正。普通和 Sixel 会话使用同一份构建源码，由启动器决定是否声明 Sixel 终端能力。

同步更新结束时，含图像的行交给场景渲染器按文字、图像的顺序重绘。这样修改同一行的提交信息或选中标记时，不会用空格擦掉未变动的 Sixel 节点。`python3 tests/tmux-sixel-redraw.py /path/to/built/tmux` 使用独立套接字验证这个场景，测试期间不主动刷新客户端。

在独立边框布局中，可用 `kael-tmux set-option -p -t %11 @pane-border-glow pulse-focused` 让指定窗格聚焦时整圈渐亮渐暗、失焦时顺时针流动。使用 `always` 时，两种状态均为顺时针流光。把 `%11` 换成目标窗格的 ID。

默认配置让普通窗格聚焦时以草绿色整圈渐亮渐暗。远程连接窗格采用樱白粉，聚焦时整圈渐亮渐暗，失焦时顺时针流动。Mark 窗格在两种焦点状态下都以阳橙色整圈渐亮渐暗。顺时针亮部扫过标题时会同步提亮文字。

模型训练窗格按前台进程识别，支持常见训练启动器、Python 训练脚本和 Box Avoid 模型评估。识别后采用星光紫，聚焦时整圈渐亮渐暗，失焦时顺时针流动。前台任务结束后恢复普通样式。

Starship 的提示符因命令失败变红时，分屏边框以珊瑚红整圈渐亮渐暗，切走焦点后仍持续。提示符恢复正常后，边框也恢复原样。

菜单导航与传输共用 `@pane-border-progress` 开关。导航单独保存，不改变 `pane_pb_state` 和 `pane_pb_progress`。选项变化在 80 毫秒内过渡，从末项循环到首项直接复位。命令面板取 fzf 的 `FZF_POS` 和 `FZF_MATCH_COUNT`，在打开面板的窗格上显示。

在普通屏幕原地重绘整行时，`Menu 3/10`、`Item 3/10`、`Page 3/10`、`菜单 3/10` 和 `第 3/10 页` 等完整计数可以驱动导航。换行、整行清除或前台进程组变化时清除。备用屏幕和只重绘局部数字的程序可主动上报。以下示例在 Kael tmux 内显示第三项，退出时清理。只发送位置和总数，无需传入选项文本。

```sh
(
    trap 'printf "\033]777;kael-nav;clear\007"' EXIT
    printf '\033]777;kael-nav;menu;3/10\007'
    sleep 2
)
```

筛选无结果时上报 `menu;0/0`。Zsh 补全使用 `zsh;` 前缀，命令面板使用 `palette;` 前缀。关闭时均发送 `clear`。

自动识别传输进度时，tmux 会跳过带有 CPU、GPU、内存、显存、磁盘等常见资源标签的读数，包括同一行里的已用量和总量。单独原地刷新的百分比也不会点亮边框。下载速度、剩余时间标记、进度条图案等可以帮助识别传输。若脚本只输出百分比，可用 `progress: 42%` 或 OSC 9;4 明确上报。用 `python3 tests/tmux-interaction.py /path/to/built/tmux` 验证识别规则和边框交互。

用 `kael-tmux task run -- cargo test` 运行编译或测试。运行时边框为天蓝色流光，成功时薄荷绿渐亮一次，失败时珊瑚红短闪两次后持续呼吸，切走焦点后仍保留。脚本可用 `kael-tmux task start`、`kael-tmux task progress 40`、`kael-tmux task done` 或 `kael-tmux task fail` 明确上报状态。`kael-tmux task clear` 清除状态，可在子命令前用 `--pane %11` 指定窗格。

`tail -F build.log | kael-tmux task watch` 转发日志，并在带 `WARN`、`WARNING`、`ERROR` 或 `CRITICAL` 级别的日志行出现时提示失焦窗格。也可以用 `kael-tmux task warn` 显式上报。琥珀色顶部细线先短亮再转为低亮度，聚焦后清除。Mark 优先显示，任务状态优先于日志告警。

`build.sh` 先校验源码快照，再应用补丁并为目标架构编译。可以通过 `KAEL_BUILD_JOBS` 设置并行任务数。

配置了 `@kael-prefix-hint` 时，客户端在进入 prefix 键表 400 毫秒后在工作区右下角绘制只读浮层。切换键表时取消计时，重复按键期间隐藏提示。运行 `python3 tests/tmux-interaction.py /path/to/built/tmux` 可通过嵌套的临时 tmux 服务验证多客户端隔离、滚动输出、快捷键与窗口缩放。

平铺窗格的 `pane-border-format` 用 `#{pane_title_drag}` 和 `#[norange,default]` 标出可拖动的标题。拖动状态按客户端保存。目标中央一半宽、一半高的区域用于交换，外围按相对距离选择最近的边。拖动时在布局副本上模拟分割和移除，预览框包含源窗格释放的空间。绿框表示移动，蓝框表示交换，橙框表示目标空间不足。预览只绘制在当前客户端，按 `Esc` 取消。松开时重新确认源窗格和目标窗格，再调用 `swap-pane` 或 `move-pane`。升级时需重新构建并部署配置，重启 tmux 服务后生效。

带边框的 `display-popup` 弹窗复用浮动窗格的鼠标操作。左键拖动上边框中部移动，拖动侧边、下边或角落调整大小。弹窗内的鼠标事件仍交给应用。状态栏 Gitoui 使用 `display-popup -E -e KAEL_POPUP_ESC=1`，程序退出或用户按 Esc 时关闭弹窗。其他 `-E` 弹窗仍由应用处理 Esc。重建后需启动新的 tmux 服务才能使用这些功能。

### Tabby 窗格布局

定制 tmux 在客户端的同步绘制区间内发送 `OSC 7759`，再通过 `OSC 7757` 标注边框笔画。插件只在备用屏幕、尺寸吻合且平铺窗格完整覆盖工作区时启用。正文沿用同一条终端连接和 xterm 解析器，Tabby 负责每个窗格的画布、像素边界和底栏位置。保留原字符尺寸，FitAddon 在正常计算的行数上加一，tmux 通过常规 PTY resize 收到新尺寸。

```text
ESC ] 7759 ; 1;cols;rows;windowId;activePaneId;flags;id,x,y,w,h,f;... ESC \
ESC ] 7759 ; 0 ESC \
```

消息格式中的空格仅用于说明。第一种消息的参数均为十进制整数，行数包含底栏。每条窗格记录给出正文的零起始列、行、宽、高和浮动标志，记录按从底到顶排列。`flags` 的第 0、1、2 位依次表示最大化、存在覆盖层、存在浮动窗格。消息只携带几何信息和标识，不含窗格标题、命令或正文。第二种消息取消当前布局。普通终端仍接收标准字符输出。

在仓库根目录运行 `python3 tests/tmux-pane-layout.py /path/to/built/tmux` 验证真实 PTY 传输与回退，运行 `node --test tests/tabby-pane-layout.test.js tests/tabby-popup-edges.test.js` 验证画布、坐标和菜单边缘。

### 本地边框动画与拖拽预览

开启独立画布的客户端可接管边框动画和标题拖动预览。协商按客户端进行，同一服务中可混合使用旧终端和新版 Tabby。下面使用转义形式表示协议字节。

```text
\033]7760;?\033\\
\033]7760;1\033\\
\033]7760;1;paneId,mode,periodMs,phaseMs;...\033\\
\033]7760;0\033\\
\033]7761;1;windowId;sourceId;targetId;sourceIndex;targetIndex;drop;small;left;top;right;bottom\033\\
\033]7761;0\033\\
```

tmux 只在可用的 7759 布局中查询能力。Tabby 确认备用屏幕、鼠标协议和画布边框后应答 1，卸载时应答 0。无应答时仍由 tmux 绘制。启用后，7757 携带未调光的颜色，7760 描述周期和相位。模式 1 是整圈呼吸，2 是沿边框的流光。空列表取消所有本地时钟。进度和短闪继续使用原生更新。

7761 的坐标为包含边框的闭区间，单位为字符格。动作 2 到 7 依次表示引导、交换、左、右、上、下，`small=1` 表示空间不足。tmux 在布局副本上计算落点，Tabby 根据真实像素边界绘制提示。拖动结束、布局失效或取消时发送 0。旧服务仍可使用字符格提示。

可用以下测试检查协商、混合客户端、拖动、菜单鼠标命中和图像重绘。

```sh
python3 tests/tmux-local-borders.py /path/to/built/tmux
python3 tests/tmux-drop-layout.py /path/to/built/tmux
python3 tests/tmux-menu-input.py /path/to/built/tmux
python3 tests/tmux-sixel-redraw.py /path/to/built/tmux
node --test tests/tabby-*.test.js
```
