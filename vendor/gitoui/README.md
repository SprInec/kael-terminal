# Kael Gitoui

`build.sh` 校验 Gitoui 0.5.5 的源码包，按脚本顺序应用补丁，再将 `kael/` 放入上游源码的 `src/kael/`。最后通过 Cargo 锁定依赖构建，成功才会替换目标程序。不要直接修改 Cargo 缓存中的包。

| 文件 | 维护内容 |
| --- | --- |
| `kael-workspace.patch` | 连接 Gitoui 事件循环、图形缓存、提交列表、Diff、Compare 和冲突编辑器 |
| `context-menu.patch`、`kael/menu.rs` | 提交、分支、标签和工作区的右键菜单，组合徽标的命中范围、远程分支操作与标签推送。菜单使用 tmux 的直角边框、贯通分隔线和选中配色。在 tmux 内，Git 操作下方会按窗格状态显示 Float/Tile 和 Zoom/Unzoom。图标使用与引用栏一致的粗体字符和两侧留白，Tabby 的 `gitoui-icons.js` 统一绘制尺寸、线宽与中心位置。独立边框版 tmux 在 `config/tmux/independent-borders.conf` 中为 gitoui 转发右键 |
| `detail-refs.patch`、`kael/detail_refs.rs` | 提交详情的引用徽标沿用列表图标与颜色，当前分支在前，按完整徽标换行。仅在同一提交有对应本地分支时合并远程名称 |
| `reference-badges.patch` | 主列表的分支与标签布局、截断规则和点击范围。Git 标签跟随对应节点的颜色，作者历史使用筛选后分支图的配色。作者历史在 `kael/panels.rs` 中按行紧排 Git 标签、提交类型与标题，隐藏分支名。Tabby 的 `gitoui-icons.js` 绘制图标、名称和描边 |
| `graph-dimming.patch` | 未选中分支的线条和节点保留原色，使用 35% 不透明度。提交信息、标记、作者、SHA 和日期使用原前景色的 50% RGB 强度 |
| `visible-graph-width.patch` | 按可见节点和连线收紧图列，保留一格间隔，宽图支持横向滚动 |
| `author-graph.patch`、`kael/author_graph.rs` | 作者历史沿父链连接最近的可见祖先，去掉可经其他路径到达的冗余连线，保留独立分支和原始合并标记。图列最多占 12 格，超宽时跟随选中节点。图列和日期间留两格，重绘 Sixel 时清除间隔内的旧线条。复用主列表的图布局、配色和 Sixel 输出，其他协议使用字符图 |
| `kael/calendar.rs` | 作者提交日历按本地日期统计，周一开头。网格和星期分布共用星期轴，条形长度相对最活跃的星期，占比以当前显示范围的提交总数为分母。全部历史按周分页，共用同一色阶。较矮的窗口按时间段显示单日峰值 |
| `joined-borders.patch` | 主列表和比较页共享连续底线，提交详情与 Diff 分隔线按实际列位置连接。边框不占用内容行或鼠标点击区域 |
| `workspace-tools.patch` | 状态栏、导航恢复、历史版本路径与比较、Blame 和字符级 Diff |
| `kael/workspace.rs`、`kael/explore.rs`、`kael/navigation.rs` | 缩略条、组合条件、分支聚焦、文件树、版本预览、管理页和导航历史 |
| `kael/mod.rs` | 布局、选择、搜索、键盘和鼠标分派、危险操作确认 |
| `kael/panels.rs` | 引用、详情、命令列表、时间线及统计绘制 |
| `kael/data.rs` | 提交详情、远端跟踪引用和最近 90 天的数据采集 |
| `../../config/gitoui/themes/kael-tmux.toml` | 主题和图形颜色 |

## 构建与验证

在 Kael 仓库根目录运行以下命令。第一个参数可指定临时目标，第二个可指定本地源码包。未传入源码包时构建脚本会下载固定版本。

```sh
work=$(mktemp -d)
./vendor/gitoui/build.sh "$work/gitoui"
python3 tests/gitoui-interaction.py "$work/gitoui"
python3 tests/gitoui-interaction.py "$work/gitoui" sixel
python3 tests/gitoui-popup-borders.py "$work/gitoui"
python3 tests/gitoui-redraw.py "$work/gitoui"
python3 tests/gitoui-workspace.py "$work/gitoui" ascii
python3 tests/gitoui-workspace.py "$work/gitoui" sixel
```

交互测试创建临时仓库、独立配置和 tmux 套接字，检查布局断点、拖动、悬停、上下文菜单、搜索、统计、折叠、双击比较、Diff 导航及 Reset 取消。测试会核对 HEAD 和工作树状态。浮窗边框测试使用交错的中文提交标题，逐行检查统计、详情、命令面板和时间线的两侧边框、四角及关闭后的文字恢复。字符捕获只能验证图形协议下的交互和文字布局。节点边缘、选中外环和拖动过程还应在实际客户端检查。

重绘测试在独立伪终端中检查单步切换的图像更新量，并用 55 条侧分支验证横向滚动与首尾跳转。测试还会在没有键盘输入和尺寸通知时反复切换 110×20 与 237×43，检查每一行分支图是否随 References 侧栏重新定位。

Sixel 在缩放前裁剪图像。提交列表先绘制文本，再逐行擦除旧图并放置新图。直连终端时 Gitoui 使用 DEC 2026 同步更新。tmux 中的 Sixel 输出由 tmux 统一同步，避免旧服务在嵌套同步结束时用整行文字覆盖图像。窗口尺寸稳定后仅补绘一次图形。后台加载期间先绘制已有拓扑的可见行，图像尚未就绪或协议无法裁剪时使用字符图。

Gitoui 使用终端的焦点事件区分活动和非活动窗口。悬停不会弹出提交或文件预览，也不会切换选中分支。失焦会清除悬停高亮，保留手动打开的面板。tmux 需要开启 `focus-events`，Kael 已默认开启。

## 数据口径

- 配置远端后，分支图用空心圆 `○` 表示未推送的普通提交，用空心菱形 `◇` 表示未推送的合并提交。标签只显示在引用列表和提交信息中，不改变节点形状或填充。判断范围包括所有本地分支和 HEAD，只要任一远端跟踪分支已包含该提交，就沿用原有节点样式。没有配置远端时保留原样。Gitoui 内推送成功后自动更新，在其他工具中推送后可按 `r` 刷新。
- 引用状态来自本地分支、HEAD 和远端跟踪引用。每组最多遍历五万条可达提交，不确定时显示 unknown。它不能证明服务器此刻的状态。
- 统计读取本地所有引用最近 90 天的 Git 历史，按本地提交日期计数，作者使用 Git 邮件映射后的姓名。增删量来自 numstat，二进制文件不计行数。重命名按删除和新增计，合并提交采用 Git 默认的历史统计方式。
- 语言图按当前索引中跟踪文件的扩展名计数。详情缓存按需生成，达到 48 项后清空。使用命令面板中的“重新读取统计”刷新本地数据。
- `KAEL_REDUCED_MOTION=1` 减少 Kael 过渡效果。`KAEL_GITOUI_CLASSIC=1` 启用原来的列表布局，保留命令面板和安全确认。
