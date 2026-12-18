# 定制 tmux

`independent-borders.tar.gz` 是本机使用的独立边框源码快照。源码来自 tmux 的独立边框 PR，提交为 `acbcff8b41ca9b8d92c2cc83da0a6592e00115da`。源码许可随档案提供，并在此附上 `COPYING`。 [上游 PR #5433](https://github.com/tmux/tmux/pull/5433)

`kael.patch` 从本机的传输进度版与原始快照比对生成，包含边框发光、进度、图像相关游标和绘制修正。普通和 Sixel 会话使用同一份构建源码，由启动器决定是否声明 Sixel 终端能力。

同步更新结束时，含图像的行交给场景渲染器按文字、图像的顺序重绘。这样修改同一行的提交信息或选中标记时，不会用空格擦掉未变动的 Sixel 节点。`python3 tests/tmux-sixel-redraw.py /path/to/built/tmux` 使用独立套接字验证这个场景，测试期间不主动刷新客户端。

在独立边框布局中，可用 `kael-tmux set-option -p -t %11 @pane-border-glow pulse-focused` 让指定窗格聚焦时整圈渐亮渐暗、失焦时顺时针流动。使用 `always` 时，两种状态均为顺时针流光。把 `%11` 换成目标窗格的 ID。

默认配置让普通窗格聚焦时以草绿色整圈渐亮渐暗。远程连接窗格采用樱白粉，聚焦时整圈渐亮渐暗，失焦时顺时针流动。Mark 窗格在两种焦点状态下都以阳橙色整圈渐亮渐暗。顺时针亮部扫过标题时会同步提亮文字。

模型训练窗格按前台进程识别，支持常见训练启动器、Python 训练脚本和 Box Avoid 模型评估。识别后采用星光紫，聚焦时整圈渐亮渐暗，失焦时顺时针流动。前台任务结束后恢复普通样式。

Starship 的提示符因命令失败变红时，分屏边框以珊瑚红整圈渐亮渐暗，切走焦点后仍持续。提示符恢复正常后，边框也恢复原样。

用 `kael-tmux task run -- cargo test` 运行编译或测试。运行时边框为天蓝色流光，成功时薄荷绿渐亮一次，失败时珊瑚红短闪两次后持续呼吸，切走焦点后仍保留。脚本可用 `kael-tmux task start`、`kael-tmux task progress 40`、`kael-tmux task done` 或 `kael-tmux task fail` 明确上报状态。`kael-tmux task clear` 清除状态，可在子命令前用 `--pane %11` 指定窗格。

`tail -F build.log | kael-tmux task watch` 转发日志，并在带 `WARN`、`WARNING`、`ERROR` 或 `CRITICAL` 级别的日志行出现时提示失焦窗格。也可以用 `kael-tmux task warn` 显式上报。琥珀色顶部细线先短亮再转为低亮度，聚焦后清除。Mark 优先显示，任务状态优先于日志告警。

`build.sh` 先校验源码快照，再应用补丁并为目标架构编译。可以通过 `KAEL_BUILD_JOBS` 设置并行任务数。

配置了 `@kael-prefix-hint` 时，客户端在进入 prefix 键表 400 毫秒后在工作区右下角绘制只读浮层。切换键表时取消计时，重复按键期间隐藏提示。运行 `python3 tests/tmux-interaction.py /path/to/built/tmux` 可通过嵌套的临时 tmux 服务验证多客户端隔离、滚动输出、快捷键与窗口缩放。
