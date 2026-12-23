"""Terminal plan browser, live execution view and plain-text fallback."""
from collections import Counter, deque
import codecs
import os
from pathlib import Path
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import termios
import time
import unicodedata


def clean(value):
    return "".join(c if c.isprintable() else ascii(c)[1:-1] for c in str(value))


def cells(text):
    return sum(0 if unicodedata.combining(c) else 2 if unicodedata.east_asian_width(c) in "WF" else 1
               for c in text)


def wrap(text, width):
    line, used = "", 0
    for c in text:
        size = cells(c)
        if used + size > width:
            yield line
            line, used = "", 0
        line += c
        used += size
    yield line


def compact(text, width):
    if cells(text) <= width:
        return text
    return "..." + next(wrap(text[::-1], width - 3))[::-1]


def short(path):
    home = str(Path.home()) + "/"
    return "~/" + path[len(home):] if path.startswith(home) else path


def row_text(kind, value, width):
    if kind == "工具" and "  https://" in value:
        name, url = value.split("  ", 1)
        version = url.rsplit("/", 2)[-2]
        return next(wrap(f"{name:10} {version}", width))
    return compact(short(value), width)


class Console:
    def __init__(self):
        self.tty = (sys.stdout.isatty() and os.getenv("TERM", "dumb") not in ("", "dumb")
                    and not os.getenv("CI") and os.getenv("KAEL_UI") != "plain")
        self.color = self.tty and "NO_COLOR" not in os.environ
        self.width = max(20, min(96, shutil.get_terminal_size().columns - 1))
        self.title = os.getenv("KAEL_UI_TITLE")
        self.browse = self.review = self.approved = False
        self.kept = []
        self.pane = (self.tty and os.getenv("TMUX") and os.getenv("TMUX_PANE")
                     and os.getenv("KAEL_PROGRESS") != "off")
        self.live = os.getenv("KAEL_LIVE") == "1"
        self.base = 0
        self.last = None

    def progress(self, percent):
        if not (self.pane or self.live):
            return
        value = self.base + (100 - self.base) * percent // 100
        if self.last is None or value > self.last:
            self.last = value
            if self.pane:
                print(f"\033]9;4;1;{value}\007", end="", flush=True)
            if self.live:
                print(f"\036{value}", flush=True)

    def step(self, percent, action, index, total, path):
        self.progress(percent)
        if self.live:
            print(f"[FILE] {action}  {index + 1}/{total}  {short(clean(path))}", flush=True)

    def finish(self, success):
        if self.last is not None:
            if success:
                self.progress(100)
            if self.pane:
                print("\033]9;4;0;0\007", end="", flush=True)
            self.last = None

    def navigation(self, current=None, total=0):
        if self.pane:
            value = "clear" if current is None else f"menu;{current}/{total}"
            print(f"\033]777;kael-nav;{value}\007", end="", flush=True)

    def paint(self, text, code="1;36"):
        return f"\033[{code}m{text}\033[0m" if self.color else text

    def header(self, title):
        if not self.title:
            self.title = title
            print(f"\n  {self.paint('///')} {self.paint('KAEL TERMINAL', '1')}  /  {title}")
            if self.tty:
                print("  " + self.paint("-" * (min(self.width, 87) - 2)))

    def status(self, tag, message, code="1;36"):
        print(f"  {self.paint('[' + tag + ']', code)}  {message}", flush=True)

    def plan(self, rows, preview):
        rows = self.kept + list(rows)
        self.kept = []
        if self.browse and preview and self.tty and sys.stdin.isatty():
            extra = [tuple(item.split(" ", 1)) for item in os.getenv("KAEL_PLAN_ITEMS", "").splitlines()
                     if " " in item]
            if os.getenv("KAEL_PLAN_GIT"):
                extra.insert(0, ("Git", os.environ["KAEL_PLAN_GIT"]))
                if diff := os.getenv("KAEL_PLAN_DIFF"):
                    with open(diff, encoding="utf-8", errors="replace") as stats:
                        extra[1:1] = [("Git", line.strip()) for line in stats]
            if self.viewer(extra + rows):
                return
            rows = extra + rows
            if self.review and rows:
                self.status("INFO", "交互界面不可用。请用 --no-tui 直接执行，或调整窗口后重试。")
        if not rows:
            return
        counts = Counter(action for action, _ in rows)
        self.status("PLAN", "  /  ".join(f"{action} {n}" for action, n in counts.items()))
        for action, path in rows:
            if self.live and action != "保留本地修改":
                continue
            if not self.tty:
                print(action, path)
                continue
            label = LABELS.get(action, action)
            prefix = "    " + label + " " * (10 - cells(label))
            for i, line in enumerate(wrap(short(clean(path)), self.width - cells(prefix))):
                print((self.paint(prefix, COLORS.get(action, "36")) if not i else " " * cells(prefix)) + line)

    def viewer(self, rows):
        if not rows or self.width < 35 or shutil.get_terminal_size().lines < 10:
            return False
        try:
            import curses
        except ImportError:
            return False
        try:
            return curses.wrapper(draw_plan, curses, self, rows)
        except curses.error:
            return False
        finally:
            self.navigation()


LABELS = {"添加": "+ 添加", "更新并备份": "~ 更新", "移除并备份": "- 移除",
          "恢复": "< 恢复", "移除": "- 移除", "移除工具或缓存": "- 工具", "保留本地修改": "= 保留"}
COLORS = {"添加": "32", "移除": "31", "移除并备份": "31", "移除工具或缓存": "31", "保留本地修改": "33"}


# Match the two-line wordmark in bin/kael without requiring an icon font.
LOGO = ("⢀⣿⣧⡾⠋ ⢀⣴⠟⣿⡇ ⢀⣚⣛⣛⠋ ⢀⣿⠇  ",
        "⣼⡟⢿⣆  ⣾⠟⠛⣿⡇ ⣼⣿⣭⣥⠄ ⣼⣿⣤⣤⡤")
NOTES = {
    "添加": "在目标位置创建文件或链接", "更新并备份": "先保存原文件，再写入新配置",
    "移除并备份": "先保存原文件，再移除旧配置", "恢复": "恢复备份或移除托管配置段",
    "保留本地修改": "检测到本地修改，将保留当前内容", "移除": "移除由部署创建的文件",
    "移除工具或缓存": "清理 Kael 专用工具或缓存", "APT": "通过 APT 检查并安装系统依赖",
    "工具": "检查本地缓存，按需下载并校验 SHA-256", "构建": "从项目源码构建工具",
    "安装": "检查并安装所需组件", "Git": "将当前分支快进到指定提交",
}


def palette(c, enabled):
    bold, dim, reverse = c.A_BOLD, c.A_DIM, c.A_REVERSE
    mono = (bold, bold, dim, reverse, reverse | bold, bold, bold, bold)
    if not enabled or not c.has_colors() or c.COLORS < 8 or c.COLOR_PAIRS <= len(mono):
        return mono
    rich = c.COLORS >= 256
    colors = (81, 79, 245, 81, 79, 210, 221, 117) if rich else (6, 2, 7, 6, 2, 1, 3, 6)
    try:
        c.use_default_colors()
        for i, fg in enumerate(colors, 1):
            if i in (4, 5):
                c.init_pair(i, 16 if rich else 0, fg)
            else:
                c.init_pair(i, fg, -1)
    except c.error:
        return mono
    return tuple(c.color_pair(i) | (bold if i in (1, 2, 4, 5) else 0) for i in range(1, 9))


def draw_plan(screen, c, ui, rows):
    try:
        c.curs_set(0)
    except c.error:
        pass
    cyan, mint, muted, selected, active, red, gold, blue = palette(c, ui.color)
    tint = {"31": red, "32": mint, "33": gold}
    rows = [(action, clean(path)) for action, path in rows]
    filters = ["全部", *dict.fromkeys(action for action, _ in rows)]
    group = cursor = offset = 0
    detail = editing = confirming = False
    operation = {"BOOTSTRAP": "安装", "UPDATE": "更新", "INSTALL": "部署",
                 "UNINSTALL": "卸载", "ROLLBACK": "回滚"}.get(ui.title, "执行")
    mode = "待确认" if ui.review else "只读"
    query = ""
    previous = None
    while True:
        h, w = screen.getmaxyx()
        if h < 10 or w < 36:
            return False
        matches = [row for row in rows if query.casefold() in " ".join(row).casefold()]
        counts = Counter(kind for kind, _ in matches)
        counts["全部"] = len(matches)
        items = [row for row in matches if not group or row[0] == filters[group]]
        cursor = min(cursor, max(0, len(items) - 1))
        action, path = items[cursor] if items else ("", "")
        position = (cursor + 1 if items else 0, len(items))
        large = w >= 76 and h >= 16
        top = 4 if large else 2
        size = h - top - 5
        start = cursor // size * size
        sidebar = w >= 78 and size >= len(filters)
        left = 26 if sidebar else 2
        width = w - left - 2
        screen.erase()

        def put(y, text, style=0, x=2):
            screen.addstr(y, x, next(wrap(text, w - x - 2)), style)

        if large:
            for y, line in enumerate(LOGO):
                for i, part in enumerate((line[:6], line[6:12], line[12:18], line[18:])):
                    put(y + 1, part, (blue, cyan, mint, mint)[i], 2 + i * 6)
            put(1, ui.title, c.A_BOLD, 29)
            put(2, f"{mode}  /  {len(rows)} 项", mint, 29)
        else:
            put(0, f"/// KAEL  /  {ui.title}  [{mode}]", cyan)
        if w >= 56:
            page = f"PAGE  {start // size + 1 if items else 0:02} / {(len(items) + size - 1) // size:02}"
            put(1 if large else 0, page, cyan, w - 2 - len(page))
            if large:
                fill = (13 * position[0] + len(items) - 1) // len(items) if items else 0
                put(2, "─" * 13, muted, w - 15)
                put(2, "━" * fill, mint, w - 15)
        put(top - 1, "─" * (w - 4), muted)
        if sidebar:
            put(top, "分类", cyan)
            put(top, "TAB", muted, 18)
            for i, name in enumerate(filters):
                style = active if i == group else (0 if counts[name] else muted)
                label = (" > " if i == group else "   ") + name
                put(top + 1 + i, label + " " * (15 - cells(label)) + f"{counts[name]:4} ", style)
            for y in range(top, h - 4):
                put(y, "│", muted, 23)
        heading = "详情" if detail else filters[group]
        put(top, heading, cyan, left)
        counter = f"{position[0]} / {position[1]}"
        put(top, counter, muted, w - 2 - len(counter))
        if query and not editing:
            put(top, compact("/ " + query, width - cells(heading + counter) - 4), gold, left + cells(heading) + 2)
        if not items:
            put(top + 1, "没有匹配项", gold, left)
            put(top + 2, "Esc 清空搜索  Tab 切换分类", muted, left)
        elif detail:
            info = [action, *wrap(NOTES.get(action, ""), width - 2), "", *wrap(path, width - 2)]
            offset = min(offset, max(0, len(info) - size))
            for i, line in enumerate(info[offset:offset + size], offset):
                put(top + 1 + i - offset, line, mint if i == 0 else 0, left)
        else:
            for i, (kind, value) in enumerate(items[start:start + size], start):
                y = top + 1 + i - start
                label = LABELS.get(kind, kind)
                prefix = ("> " if i == cursor else "  ") + label + " " * (10 - cells(label))
                text = row_text(kind, value, width - 12)
                if i == cursor:
                    line = prefix + text
                    put(y, line + " " * (width - cells(line)), selected, left)
                else:
                    put(y, prefix, tint.get(COLORS.get(kind), blue), left)
                    put(y, text, 0, left + 12)
        put(h - 4, "─" * (w - 4), muted)
        if confirming:
            put(h - 3, f"确认{operation}全部 {len(rows)} 项？", red if ui.title == "UNINSTALL" else gold)
            keys = "y 确认执行  n 返回  q 退出"
        elif editing:
            put(h - 3, "/ " + compact(query, w - 8) + "_", gold)
            keys = "Enter 确认  Esc 清空"
        else:
            if items:
                label = path.rsplit("/", 1)[-1] if action == "工具" else short(path)
                put(h - 3, action, mint)
                put(h - 3, compact(label, w - 6 - cells(action)), 0, 4 + cells(action))
            if detail:
                keys = "j/k 滚动  Enter 返回  q 退出"
            elif w >= 66:
                keys = "j/k 移动  Tab 分类  / 搜索  Enter 详情  PgUp/PgDn 翻页  q 退出"
            else:
                keys = "j/k 移动  Tab 分类  / 搜索  q 退出" if w >= 38 else "Tab 分类  / 搜索  q 退出"
            if ui.review:
                keys = f"x {operation}  q 取消"
                if w >= 54:
                    keys = "Tab 分类  / 搜索  Enter 详情  " + keys
                elif w >= 36:
                    keys = "Tab 分类  / 搜索  " + keys
        x = 2
        for part in keys.split("  "):
            key, _, hint = part.partition(" ")
            put(h - 2, key + " ", mint if key in ("x", "y") else cyan, x)
            put(h - 2, hint, 0, x + cells(key) + 1)
            x += cells(part) + 2
        screen.refresh()
        if position != previous:
            ui.navigation(*position)
            previous = position
        key = screen.get_wch()
        if confirming:
            if key in ("y", "Y"):
                ui.approved = True
                return True
            if key == "q":
                return True
            if key in ("n", "N", "\x1b"):
                confirming = False
        elif editing:
            if key in ("\n", "\r", c.KEY_ENTER):
                editing = False
            elif key == "\x1b":
                query, editing = "", False
            elif key in (c.KEY_BACKSPACE, "\x7f", "\b"):
                query = query[:-1]
            elif isinstance(key, str) and key.isprintable():
                query += key
            cursor = 0
        elif key == "\x1b" and query:
            query, cursor, detail = "", 0, False
        elif key in ("q", "\x1b"):
            return True
        elif key == "x" and ui.review:
            confirming = True
        elif key == "/":
            editing, detail = True, False
        elif key in ("\n", "\r", c.KEY_ENTER) and items:
            detail, offset = not detail, 0
        elif key in ("\t", c.KEY_BTAB):
            group = (group + (1 if key == "\t" else -1)) % len(filters)
            cursor = offset = 0
            detail = False
        elif key in ("j", c.KEY_DOWN, c.KEY_NPAGE, "k", c.KEY_UP, c.KEY_PPAGE):
            step = size if key in (c.KEY_NPAGE, c.KEY_PPAGE) else 1
            if key in ("k", c.KEY_UP, c.KEY_PPAGE):
                step = -step
            if detail:
                offset = max(0, offset + step)
            else:
                cursor = max(0, cursor + step)
        elif key in ("g", c.KEY_HOME, "G", c.KEY_END):
            cursor = 0 if key in ("g", c.KEY_HOME) else max(0, len(items) - 1)
            detail = False


def log_text(line):
    return clean(re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", line).expandtabs(4))


# Children share a pipe for ordered stdout/stderr. Only this process paints the
# terminal. Leave stdin, echo and the foreground process group alone for sudo.
class Execution:
    def __init__(self, ui, log):
        self.ui, self.log = ui, log
        self.stage = "准备执行"
        self.file = ""
        self.lines = deque(maxlen=150)
        self.summary = deque(maxlen=8)
        self.errors = deque(maxlen=4)
        self.started = time.monotonic()
        self.count = 0

    def accept(self, line):
        if re.fullmatch(r"\036([0-9]{1,2}|100)", line):
            self.ui.progress(int(line[1:]))
            return
        line = log_text(line).rstrip()
        if not line:
            return
        if self.log:
            try:
                self.log.write(line + "\n")
            except OSError:
                self.log = None
        self.count += 1
        line = line.lstrip()
        self.lines.append(line[-4096:])
        match = re.match(r"\[([A-Z!]+)\]\s+(.*)", line)
        if match:
            tag, message = match.groups()
            if tag in ("RUN", "GIT", "SYNC", "APT", "ENV", "RUST", "TOOLS", "CLI", "BUILD", "TABBY", "HOST"):
                self.stage = message
                self.file = ""
            elif tag == "FILE":
                self.file = message
            elif tag in ("PLAN", "SAVE", "OK", "!"):
                self.summary.append(line)
            elif tag in ("ERR", "STOP"):
                self.errors.append(line)

    def draw(self, pending):
        w, h = shutil.get_terminal_size()
        width = max(4, min(116, w - 5))
        paint = self.ui.paint
        percent = self.ui.last or 0
        elapsed = int(time.monotonic() - self.started)
        clock = f"{elapsed // 60:02}:{elapsed % 60:02}"
        bar = max(1, width - 14)
        fill = bar * percent // 100
        frame = ["\033[H"]

        def row(text, color=""):
            text = next(wrap(text, width))
            frame.append("\033[2K  " + (paint(text, color) if color else text) + "\r\n")

        if h >= 16 and w >= 76:
            row(LOGO[0] + "    " + self.ui.title, "1;36")
            row(LOGO[1] + "    正在执行", "1;32")
            row("")
        elif h >= 10:
            row(f"/// KAEL  /  {self.ui.title}", "1;36")
        if h >= 6:
            row(self.stage + ("  /  " + self.file if self.file else ""), "1")
            if width < 16:
                row(f"{percent}%", "1;32")
            else:
                frame.append("\033[2K  " + paint("━" * fill, "1;32") + paint("─" * (bar - fill), "2")
                             + f" {percent:3}%   {clock}\r\n")
        if h >= 10:
            label = f"实时日志  /  {self.count} 行" if self.log else "实时日志  /  无法保存"
            row(label + "  " + "─" * max(0, width - cells(label) - 2), "36" if self.log else "33")
        available = max(0, h - len(frame))
        tail = []
        for line in reversed(self.lines):
            style = ("1;31" if line.startswith(("[ERR]", "E:", "error:")) else
                     "33" if line.startswith(("[!]", "W:", "warning:")) else
                     "32" if line.startswith("[OK]") else "36" if line.startswith("[") else "")
            tail.extend((part, style) for part in reversed(list(wrap(line, width))))
            if len(tail) >= available:
                break
        for part, color in reversed(tail[:available]):
            row(part, color)
        frame.append("\033[J" + paint(compact(log_text(pending), width), "1;33"))
        print("".join(frame), end="", flush=True)

    def stream(self, pipe):
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        pending = ""
        last_draw = 0
        dirty = True
        size = None
        while True:
            # Skip idle repaints so a prompt written directly to /dev/tty stays visible.
            now = time.monotonic()
            current = shutil.get_terminal_size()
            if current != size or (dirty and now - last_draw >= .08):
                # Never paint over a password prompt with terminal echo disabled.
                if not sys.stdin.isatty() or termios.tcgetattr(0)[3] & termios.ECHO:
                    self.draw(pending)
                size, last_draw, dirty = current, now, False
            if not select.select([pipe], [], [], .08 if dirty else .3)[0]:
                continue
            data = os.read(pipe.fileno(), 65536)
            parts = re.split(r"[\r\n]", pending + decoder.decode(data, final=not data))
            pending = parts.pop()
            for line in parts:
                self.accept(line)
            if not data or len(pending) > 65536:
                self.accept(pending)
                pending = ""
            if not data:
                return
            dirty = True

    def report(self, code):
        for line in self.summary:
            if code and line.startswith("[OK]"):
                continue
            tag, _, message = line.partition("]")
            self.ui.status(tag[1:], message.strip(), {"[!": "33", "[OK": "1;32"}.get(tag, "36"))
        if code:
            self.ui.status("STOP", f"{self.stage}  /  退出码 {code}", "1;31")
            for line in dict.fromkeys([*list(self.lines)[-5:], *self.errors]):
                line = line.strip()
                if self.log and cells(line) > self.ui.width * 2:
                    line = next(wrap(line, self.ui.width - 4)) + compact(line, self.ui.width - 4)
                print("    " + line)
        elif not any(line.startswith("[OK]") for line in self.summary) and self.lines:
            print("  " + self.lines[-1])
        if code == 0:
            self.ui.status("DONE", f"100%  /  用时 {time.monotonic() - self.started:.1f} 秒", "1;32")
        self.ui.status("LOG", clean(self.log.name) if self.log else "无法保存日志", "2" if self.log else "33")


def execute(title, command):
    ui = Console()
    ui.title = ui.title or title
    directory = Path(os.getenv("XDG_STATE_HOME") or Path.home() / ".local/state") / "kael-terminal/logs"
    try:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        log = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory,
                                          prefix=time.strftime("%Y%m%d-%H%M%S-"), suffix=".log", delete=False)
    except OSError:
        log = None
    view = Execution(ui, log)
    env = dict(os.environ, KAEL_LIVE="1", PYTHONUNBUFFERED="1")
    code = 1
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env) as child:
        def forward(signum, _frame):
            child.send_signal(signum)
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, forward)
        try:
            print("\033[?1049h\033[2J", end="")
            view.stream(child.stdout)
            code = child.wait()
        finally:
            print("\033[0m\033[?1049l", end="", flush=True)
            ui.finish(code == 0)
            if log:
                try:
                    log.close()
                except OSError:
                    view.log = None
    code = code if code >= 0 else 128 - code
    view.report(code)
    return code


if __name__ == "__main__":
    sys.exit(execute(sys.argv[1], sys.argv[2:]))
