"""Memory and disk analysis for the tmux status popups."""
from collections import defaultdict
import curses
from dataclasses import dataclass
import os
from pathlib import Path
from queue import Empty, Queue
import select
import shutil
import stat
import subprocess
import sys
from threading import Event, Thread
import time

import usage_actions as actions

from monitor import (BLUE, DIM, EDGE, EMPTY_BAR, GOLD, MINT, TEXT,
                     cells, clean, clipped, palette)


SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'


@dataclass
class Item:
    name: str
    size: int
    detail: str
    target: object = None
    identity: object = None
    meta: str | float = ''


def amount(n):
    for unit in ('B', 'KiB', 'MiB', 'GiB', 'TiB'):
        if n < 1024 or unit == 'TiB':
            return f'{n:.1f} {unit}' if unit != 'B' else f'{n} B'
        n /= 1024


def kib(path):
    return {k: int(v.split()[0]) * 1024 for line in path.read_text(errors='replace').splitlines()
            for k, _, v in [line.partition(':')] if v.endswith(' kB')}


@dataclass
class MemorySnapshot:
    items: list
    note: str = ''


def memory_snapshot(processes, skipped, preview=False):
    groups = defaultdict(list)
    estimated = 0
    for directory, name, identity, size, label in processes:
        if not size:
            continue
        program = os.path.basename(identity.executable) if identity else name
        estimated += label == '≈RSS'
        groups[program].append(Item(f'PID {directory.name}  {name}', size, label, identity=identity,
                                    meta=identity.executable if identity else '—'))
    items = [Item(name, sum(p.size for p in ps), f'{len(ps)} 进程', ps,
                  meta=ps[0].meta if all(p.meta == ps[0].meta for p in ps) else '多个路径')
             for name, ps in groups.items()]
    if preview:
        return MemorySnapshot(items)
    note = 'PSS 分摊共享页'
    if estimated:
        note += f' · {estimated} 个进程按 RSS 估算，可能重复'
    if skipped:
        note += f' · 跳过 {skipped} 个进程'
    return MemorySnapshot(items, note)


def proc_kib(path, field):
    # Parse only the exact field, ignoring Pss_Anon, SwapPss, etc.
    with open(path, 'rb') as stream:
        for line in stream:
            if line.startswith(field):
                return int(line.split()[1]) * 1024
    raise KeyError(field)


def memory_items(proc=Path('/proc'), stop=None, output=None):
    processes = []
    skipped = 0
    page_size = os.sysconf('SC_PAGE_SIZE')
    for pid in proc.iterdir():
        if stop and stop.is_set():
            return [], ''
        if not pid.name.isdecimal():
            continue
        identity = None
        rss = 0
        try:
            # stat already contains comm, starttime and resident pages. Read
            # the name through the last ')' as it can contain spaces and ')'.
            with open(pid / 'stat', 'rb') as stream:
                head, fields = stream.read().rsplit(b') ', 1)
            name = head.split(b'(', 1)[1].decode(errors='replace')
            values = fields.split(None, 22)
            rss = int(values[21]) * page_size
            try:
                identity = actions.Process(int(pid.name), int(values[19]), os.readlink(pid / 'exe'))
            except OSError:
                pass
        except (OSError, IndexError, ValueError):
            try:
                name = (pid / 'comm').read_text(errors='replace').rstrip('\n')
            except OSError:
                skipped += 1
                continue
        processes.append((pid, name, identity, rss, '≈RSS'))
    if output is not None:
        output.put(memory_snapshot(processes, skipped, preview=True))

    def measure(batch):
        measured = []
        missed = 0
        for pid, name, identity, _, _ in batch:
            if stop and stop.is_set():
                break
            try:
                size = proc_kib(pid / 'smaps_rollup', b'Pss:')
                label = 'PSS'
            except (OSError, KeyError, ValueError, IndexError):
                try:
                    size = proc_kib(pid / 'status', b'VmRSS:')
                    label = '≈RSS'
                except (OSError, KeyError, ValueError, IndexError):
                    missed += 1
                    continue
            measured.append((pid, name, identity, size, label))
        return measured, missed

    # Parallelize expensive kernel page-table walks only for large workloads.
    if len(processes) >= 8 and sum(p[3] for p in processes) >= 1024 ** 3:
        from concurrent.futures import ThreadPoolExecutor
        processes.sort(key=lambda p: p[3], reverse=True)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(measure, (processes[i::4] for i in range(4))))
        measured = [row for rows, _ in results for row in rows]
        skipped += sum(missed for _, missed in results)
    else:
        measured, missed = measure(processes)
        skipped += missed
    snapshot = memory_snapshot(measured, skipped)
    return snapshot.items, snapshot.note


DISK_HELPER = Path(__file__).with_name('usage-disk')


def disk_record(path, record, native):
    if native:
        size, dev, ino, sec, ns, mode, mtime, raw = record.split(b'\t', 7)
        mode = int(mode)
        identity = int(dev), int(ino), int(sec) * 10**9 + int(ns), mode
        name = os.fsdecode(raw)
        mtime = int(mtime)
    else:
        size, _, raw = record.partition(b'\t')
        entry = os.fsdecode(raw)
        if entry == str(path):
            return None
        try:
            info = os.lstat(entry)
        except OSError:
            return None
        mode, identity, mtime = info.st_mode, actions.file_identity(info), info.st_mtime
        name = os.path.basename(entry)
    directory = stat.S_ISDIR(mode)
    kind = '目录' if directory else '链接' if stat.S_ISLNK(mode) else '文件'
    return Item(name, int(size), kind, path / name if directory else None, identity, mtime)


def disk_items(path, output, stop):
    if os.access(DISK_HELPER, os.X_OK):
        try:
            child = subprocess.Popen([DISK_HELPER, path], stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, bufsize=0,
                                     env=dict(os.environ, OMP_WAIT_POLICY='PASSIVE'))
        except OSError:
            pass
        else:
            note = read_disk(child, path, output, stop, True)
            if note is not None:
                return note

    # GNU du accounts for hard links once and never follows symlinks by default.
    # NUL records preserve tabs and newlines in filenames.
    command = ['du', '-ax', '-B1', '--null', '--max-depth=1', '--', str(path)]
    if shutil.which('stdbuf'):
        command[:0] = ['stdbuf', '-o0']
    child = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
    return read_disk(child, path, output, stop, False)


def read_disk(child, path, output, stop, native):
    with child:
        pending = b''
        eof = False
        seen = False
        try:
            os.set_blocking(child.stdout.fileno(), False)
            while not stop.is_set():
                if not select.select([child.stdout], [], [], .05)[0]:
                    continue
                chunk = child.stdout.read(65536)
                if chunk is None:
                    continue
                if not chunk:
                    eof = True
                    break
                records = (pending + chunk).split(b'\0')
                pending = records.pop()
                batch = []
                for record in records:
                    item = disk_record(path, record, native)
                    if item is not None:
                        batch.append(item)
                if batch:
                    seen = True
                    output.put(batch)
        finally:
            if not eof and child.poll() is None:
                child.terminate()
        status = child.wait()
        if native and status and not seen and not stop.is_set():
            # A missing runtime library or unavailable worker threads can
            # prevent startup even when the executable exists.
            return None
        return '部分路径无法读取，结果不完整' if status or pending else '扫描完成 · 同一文件系统'


def scan(target, output, stop):
    try:
        if target is None:
            items, note = memory_items(stop=stop, output=output)
            output.put(MemorySnapshot(items, note))
            return
        output.put(disk_items(target, output, stop))
    except (OSError, ValueError, RuntimeError) as error:
        output.put('读取失败 · ' + clean(str(error)))


@dataclass(frozen=True)
class Tile:
    rank: int
    x: int
    y: int
    w: int
    h: int

    def contains(self, x, y):
        return self.x <= x < self.x + self.w and self.y <= y < self.y + self.h


def treemap(items, total, width, height):
    """Partition sorted items by weight, compensating for tall terminal cells."""
    if not total or width <= 0 or height <= 0:
        return []
    weights = []
    remaining = total
    for item in items:
        if item.size * width * height < total * 14 or len(weights) >= 120:
            break
        weights.append(item.size)
        remaining -= item.size
    if remaining:
        weights.append(remaining)
    tiles = []

    def split(lo, hi, x, y, w, h):
        if hi == lo + 1 or w * h == 1:
            rank = -1 if hi > lo + 1 or (remaining and hi == len(weights)) else lo
            tiles.append(Tile(rank, x, y, w, h))
            return
        size = sum(weights[lo:hi])
        partial = weights[lo]
        mid = lo + 1
        while mid < hi - 1 and 2 * partial + weights[mid] <= size:
            partial += weights[mid]
            mid += 1
        across = w >= 3 * h or h == 1
        span = w if across else h
        cut = min(span - 1, max(1, round(span * partial / size)))
        if across:
            split(lo, mid, x, y, cut, h)
            split(mid, hi, x + cut, y, w - cut, h)
        else:
            split(lo, mid, x, y, w, cut)
            split(mid, hi, x, y + cut, w, h - cut)

    split(0, len(weights), 0, 0, width, height)
    return tiles


# Rest, hover, selection and label colours. Keep the entire tile flat.
SWATCHES = ((23, 29, 30, 121), (24, 25, 31, 117), (60, 97, 104, 225),
            (94, 130, 136, 222), (28, 34, 35, 194), (89, 125, 132, 218),
            (18, 19, 26, 153), (237, 239, 241, 250))


@dataclass(frozen=True)
class Style:
    title: int
    accent: int
    marker: int


def tile_palette():
    styles = []
    for index, (base, hover, selected, ink) in enumerate(SWATCHES):
        first = 32 + 7 * index
        if (curses.has_colors() and curses.COLORS >= 256 and
                curses.COLOR_PAIRS >= first + 7 and not os.getenv('NO_COLOR')):
            curses.init_pair(first, ink, -1)
            variants = []
            for state, bg in enumerate((base, hover, selected)):
                pair = first + 1 + 2 * state
                curses.init_pair(pair, 231, bg)
                curses.init_pair(pair + 1, ink if not state else 255, bg)
                variants.append(Style(curses.color_pair(pair), curses.color_pair(pair + 1),
                                      curses.color_pair(first)))
            styles.append(variants)
        else:
            styles.append([Style(0, curses.A_BOLD, curses.A_NORMAL)] * 3)
    return styles


def tile_labels(name, size, total, width, height):
    """Keep numbers whole. Compact blocks sacrifice detail before identity."""
    if width <= 0 or height <= 0:
        return []
    value = amount(size)
    pct = 100 * size / total
    share = '<0.1%' if pct < .05 else f'{pct:.1f}%'
    if cells(share) > width:
        share = '<1%' if pct < 1 else f'{pct:.0f}%'
    if width < 7 and cells(name) > width and cells(share) <= width:
        return [share]
    if cells(name) > width:
        # Preserve short extensions so similarly named files remain distinct.
        suffix = Path(name).suffix
        end = suffix if suffix and cells(suffix) <= width // 2 else ''
        head = clipped(name, width - cells(end) - 1)
        name = head + '…' + end if head else ''
    if not name:
        return [share] if cells(share) <= width else []
    lines = [name]
    if height >= 2:
        if cells(value + share) + 3 <= width:
            lines.append(value + ' · ' + share)
        elif height >= 3 and cells(value) <= width:
            lines.extend([value, share])
        elif cells(share) <= width:
            lines.append(share)
    return lines


def paint_map(win, styles, top, tiles, items, selected, total, hovered=None, dirty=None):
    shown = {t.rank for t in tiles if t.rank >= 0}
    other = total - sum(items[i].size for i in shown)
    for t in tiles:
        if dirty is not None and t.rank not in dirty:
            continue
        grouped = t.rank < 0
        active = selected not in shown if grouped else selected == t.rank
        name = '其他' if grouped else clean(items[t.rank].name)
        if grouped and t.w >= 14:
            name += f' · {len(items) - len(shown)} 项'
        size = other if grouped else items[t.rank].size
        variants = styles[-1 if grouped else t.rank % (len(styles) - 1)]
        style = variants[2 if active else 1 if t.rank == hovered else 0]
        x, y = t.x + 2, t.y + top
        padded = t.w >= 5 and t.h >= 3
        try:
            for row in range(t.h):
                win.addstr(y + row, x, ' ' * t.w, style.title)
            # Keep the marker and rank together, clear of the centred label.
            ranked = t.w >= 13 and t.h >= 5
            inset = int(ranked and t.h >= 8)
            if active:
                win.addstr(y + inset, x + int(ranked), '●', style.title | curses.A_BOLD)
            if ranked:
                rank = '+' if grouped else f'{t.rank + 1:02}'
                win.addstr(y + inset, x + 3, rank, style.accent)
                if t.w >= 22 and not grouped and items[t.rank].target:
                    win.addstr(y + inset, x + t.w - 3, '▸', style.accent)
            room = t.w - 2
            lines = tile_labels('余' if grouped and room < 4 else name, size, total,
                                room, t.h - 2 if padded else t.h)
            # Large blocks have space to separate the title from its figures.
            gap = int(t.h >= 9 and len(lines) == 2)
            first = (t.h - len(lines) - gap) // 2
            for i, line in enumerate(lines):
                col = (t.w - cells(line)) // 2
                win.addstr(y + first + i + (gap if i else 0), x + col, line,
                           style.accent if i else style.title | curses.A_BOLD)
        except curses.error:
            pass  # Resize during rendering.


def paint_detail(win, styles, tiles, items, selected, total, hovered):
    """Keep long names readable without resizing the hovered rectangle."""
    h, w = win.getmaxyx()
    rank = selected if hovered is None else hovered
    if rank == -1:
        shown = {t.rank for t in tiles if t.rank >= 0}
        size = total - sum(items[i].size for i in shown)
        name = f'其他 {len(items) - len(shown)} 项 · 点击查看列表'
        style = styles[-1][0]
    else:
        size = items[rank].size
        name = clean(items[rank].name)
        style = styles[rank % (len(styles) - 1)][0]
    prefix = '悬停' if hovered is not None else f'{selected + 1}/{len(items)}'
    pct = 100 * size / max(1, total)
    share = '<0.1%' if 0 < pct < .05 else f'{pct:.1f}%'
    line = f'{prefix}  ·  {amount(size)}  ·  {share}  ·  {name}'
    try:
        win.addstr(h - 2, 2, ' ' * (w - 4))
        win.addstr(h - 2, 2, clipped(line, w - 4), style.marker)
    except curses.error:
        pass


def redraw_hover(win, styles, top, tiles, items, selected, total, old, new):
    paint_map(win, styles, top, tiles, items, selected, total, new, dirty={old, new})
    paint_detail(win, styles, tiles, items, selected, total, new)
    win.refresh()


def list_start(selected, page, count, start=0):
    # Preserve row positions until the selection crosses the viewport edge.
    return max(0, min(max(start, selected - page + 1), selected, count - page))


def metadata(item, disk, width):
    if disk:
        try:
            return time.strftime('%Y-%m-%d  %H:%M', time.localtime(item.meta))
        except (TypeError, ValueError, OverflowError, OSError):
            return '—'
    path = clean(item.meta)
    if cells(path) > width:
        return '…' + clipped(path[::-1], width - 1)[::-1]
    return path


def draw(win, attrs, styles, disk, target, items, selected, note, summary, mode, hovered=None, *, total, start=0, notice='', controls=None):
    h, w = win.getmaxyx()
    map_height = 0
    if total and h >= 15 and mode != 'list':
        map_height = h - 8 if mode == 'map' else (h - 7) * 3 // 5
    page = max(1, h - 6 - map_height - int(bool(map_height)))
    tiles = treemap(items, total, w - 4, map_height)
    top = h - 2 - map_height

    def put(y, x, text, colour=TEXT, bold=False, *, ink=None):
        if 0 <= y < h and 0 <= x < w - 1:
            try:
                style = attrs[colour] if ink is None else ink
                win.addstr(y, x, clipped(clean(text), w - x - 1), style | (curses.A_BOLD if bold else 0))
            except curses.error:
                pass

    win.erase()
    if h < 10 or w < 42:
        put(0, 1, '请放大到 42 列 × 10 行 · q 退出', GOLD)
        win.refresh()
        return page, [], top
    title = clean(str(target)) if target is not None else '按程序汇总'
    mode_label = '列表' if not tiles else ('大图' if mode == 'map' else '组合')
    if cells(title) > w - 20:
        title = '…' + clipped(title[::-1], w - 21)[::-1]
    put(0, 2, '◆  ' + title, MINT, True)
    put(0, w - 14, 'Tab  ' + mode_label, BLUE)
    metrics = [*summary, '合计 ' + amount(total)]
    x = 2
    for metric in metrics:
        label, _, value = metric.partition(' ')
        if x + cells(metric) >= w - 1:
            break
        put(1, x, label, DIM)
        put(1, x + cells(label) + 1, value, TEXT, True)
        x += cells(metric) + 4
    if not note:
        note = SPINNER[int(time.monotonic() * 10) % 10] + ('  正在扫描 · 当前结果' if disk else '  RSS 估算 · 正在读取 PSS' if items else '  正在扫描')
    put(2, 2, notice or f'{len(items)} 项  ·  {note}', GOLD if notice or '不完整' in note or '失败' in note else DIM)
    bar = min(74, w // 3) if w >= 78 else 0
    percent_end = w - 3
    bar_x = percent_end - 9 - bar
    value_end = bar_x - 3 if bar else percent_end - 9
    kind_x = value_end - 22
    name_x = 9 if w >= 60 else 4
    meta_x = kind_x // 2 if kind_x >= 54 else None
    name_end = meta_x or (kind_x if w >= 55 else value_end - 10)
    if w >= 60:
        put(3, 2, '排名', DIM)
    put(3, name_x, '目录与文件' if disk else '程序名称' if target is None else '进程名称', BLUE, True)
    if meta_x:
        put(3, meta_x, '修改时间' if disk else '程序路径', DIM)
    if w >= 55:
        put(3, kind_x, '类型' if disk else '进程数' if target is None else '统计方式', DIM)
    put(3, value_end - 8, '占用量 ↓', BLUE, True)
    put(3, percent_end - 4, '占比', DIM)
    if not items and note.startswith('扫描完成'):
        put(4, 2, '空目录', DIM)
    if bar:
        put(3, bar_x, '相对最大项', DIM)
    start = list_start(selected, page, len(items), start)
    for rank in range(start, min(start + page, len(items))):
        item = items[rank]
        marker = styles[rank % (len(styles) - 1)][0].marker
        y = 4 + rank - start
        active = rank == selected
        put(y, 2, '●' if active else '▪', ink=marker, bold=active)
        if w >= 60:
            put(y, 4, f'{rank + 1:02}' if rank < 9999 else '…', ink=marker, bold=active)
        label = ('▸ ' if item.target else '') + clean(item.name)
        space = name_end - name_x - 2
        if cells(label) > space:
            label = clipped(label, space - 1) + '…'
        put(y, name_x, label, ink=marker if active else attrs[TEXT], bold=active)
        if meta_x:
            put(y, meta_x, metadata(item, disk, kind_x - meta_x - 2), DIM)
        if w >= 55:
            put(y, kind_x, clipped(item.detail, 10), DIM, ink=marker if active else None)
        value = amount(item.size)
        put(y, value_end - len(value), value, ink=marker, bold=active)
        pct = 100 * item.size / max(1, total)
        percent = '<0.1%' if 0 < pct < .05 else f'{pct:.1f}%'
        put(y, percent_end - len(percent), percent, ink=marker if active else None)
        if bar:
            ticks = max(int(item.size > 0), round(bar * item.size / max(1, items[0].size)))
            put(y, bar_x, '━' * ticks, ink=marker, bold=True)
            put(y, bar_x + ticks, '─' * (bar - ticks), EMPTY_BAR)
    if tiles:
        put(top - 1, 2, '▦  占用分布', MINT, True)
        put(top - 1, 15, '─' * (w - 31), EDGE)
        put(top - 1, w - 14, '双击展开', DIM)
        paint_map(win, styles, top, tiles, items, selected, total, hovered)
    if items:
        paint_detail(win, styles, tiles, items, selected, total, hovered)
    hints = [('Enter', '展开'), ('←', '返回')] if w >= 60 else [('q', '退出')]
    if disk:
        hints.append(('d', '回收站'))
    elif target is not None:
        hints.extend([('x', '结束'), ('X', '强制结束')])
    if w >= 60:
        hints.append(('q', '退出'))
    hints.extend([('r', '刷新'), ('↑↓', '选择')])
    if disk:
        hints.extend([('/', '根目录'), ('~', '家目录'), ('.', '当前目录')])
    x = 2
    for key, action in hints:
        if x + cells(key + action) + 1 >= w - 1:
            break
        if controls is not None and len(key) == 1:
            controls.update({col: ord(key) for col in range(x, x + cells(key + action) + 1)})
        put(h - 1, x, key, GOLD if key in ('x', 'X', 'd') else MINT, True)
        put(h - 1, x + cells(key) + 1, action, DIM)
        x += cells(key + action) + 4
    win.refresh()
    return page, tiles, top


def panel(win, disk):
    attrs = palette()
    styles = tile_palette()
    mode = 'both'
    curses.set_escdelay(40)
    hovered = None
    curses.mouseinterval(0)
    curses.mousemask(curses.REPORT_MOUSE_POSITION | curses.BUTTON1_PRESSED |
                     curses.BUTTON4_PRESSED | getattr(curses, 'BUTTON5_PRESSED', 0))
    win.timeout(100)
    origin = Path.cwd()
    target = Path('/') if disk else None
    stack = []
    stop = Event()
    start = 0
    last_click = None
    notice = ''
    completion = Queue()
    pending = False

    def load():
        nonlocal output, stop, items, note, selected, summary, start, last_click
        stop.set()
        output, stop = Queue(), Event()
        items, note, selected = [], '', 0
        start, last_click = 0, None
        if disk:
            try:
                usage = shutil.disk_usage(target)
            except OSError:
                note, summary = '读取失败 · 目录不可用', ()
                return
            summary = (f'分区已用 {amount(usage.used)}', f'可用 {amount(usage.free)}')
        else:
            mem = kib(Path('/proc/meminfo'))
            summary = (f"内存 {amount(mem['MemTotal'])}", f"可用 {amount(mem['MemAvailable'])}")
        Thread(target=scan, args=(target, output, stop), daemon=not disk).start()

    output = items = note = selected = summary = None
    measured = None
    load()
    # ncurses enables click tracking only. Ask tmux for motion without a button.
    sys.stdout.write('\033[?1003h')
    sys.stdout.flush()
    try:
        while True:
            if pending and not completion.empty():
                success, message = completion.get_nowait()
                pending = False
                notice = clean(message)
                if success:
                    stack.clear()
                    if not disk:
                        target = None
                    load()
            changed = False
            current = items[selected] if selected else None
            if items is not measured:
                total = sum(item.size for item in items)
                measured = items
            try:
                while True:
                    result = output.get_nowait()
                    if isinstance(result, MemorySnapshot):
                        items, note = result.items, result.note
                        measured = items
                        total = sum(item.size for item in items)
                        changed = True
                    elif isinstance(result, str):
                        note = result
                    else:
                        total += sum(item.size for item in result)
                        items.extend(result)
                        changed = True
            except Empty:
                pass
            if changed:
                hovered = None
                items.sort(key=lambda item: item.size, reverse=True)
                if current:
                    if disk:
                        selected = items.index(current)
                    else:
                        selected = next((i for i, item in enumerate(items) if item.name == current.name), 0)
            controls = {}
            page, tiles, top = draw(win, attrs, styles, disk, target, items, selected,
                                    note, summary, mode, hovered, total=total, start=start,
                                    notice=notice, controls=controls)
            start = list_start(selected, page, len(items), start)
            polling = not note or pending
            # Pick up quick scans promptly, then back off for long walks.
            interval = 8 if not items or not disk else 50
            win.timeout(interval if polling else -1)
            next_poll = time.monotonic() + interval / 1000
            while True:
                key = win.getch()
                if key == -1 and polling and output.empty() and completion.empty():
                    # Don't re-sort or repaint a stationary view between batches.
                    if interval < 50:
                        interval = min(50, interval * 2)
                        win.timeout(interval)
                    if not notice:
                        try:
                            win.addstr(2, 2 + cells(f'{len(items)} 项  ·  '),
                                       SPINNER[int(time.monotonic() * 10) % 10], attrs[DIM])
                            win.refresh()
                        except curses.error:
                            pass
                    continue
                if key != curses.KEY_MOUSE:
                    if key != -1:
                        hovered = None
                    break
                try:
                    _, x, y, _, button = curses.getmouse()
                except curses.error:
                    continue
                tile = next((t for t in tiles if t.contains(x - 2, y - top)), None)
                if not button & curses.REPORT_MOUSE_POSITION:
                    hovered = None
                    break
                rank = tile.rank if tile else None
                if polling and time.monotonic() >= next_poll:
                    next_poll = time.monotonic() + .05
                    if not output.empty() or not completion.empty():
                        hovered = rank
                        break
                if rank != hovered:
                    redraw_hover(win, styles, top, tiles, items, selected, total, hovered, rank)
                    hovered = rank
            if key == curses.KEY_MOUSE:
                if button & curses.REPORT_MOUSE_POSITION:
                    continue
                if button & curses.BUTTON4_PRESSED:
                    key = curses.KEY_UP
                elif button & getattr(curses, 'BUTTON5_PRESSED', 0):
                    key = curses.KEY_DOWN
                elif not button & curses.BUTTON1_PRESSED:
                    continue
                elif y == win.getmaxyx()[0] - 1 and x in controls:
                    key = controls[x]
                elif tile is not None:
                    if tile.rank < 0:
                        shown = {t.rank for t in tiles}
                        selected = next(i for i in range(len(items)) if i not in shown)
                        mode = 'list'
                    else:
                        selected = tile.rank
                elif 4 <= y < 4 + min(page, len(items)):
                    selected = start + y - 4
                else:
                    last_click = None
                    continue
                if key == curses.KEY_MOUSE and items:
                    now = time.monotonic()
                    hit = (x, y, id(items[selected]))
                    if last_click and last_click[0] == hit and now - last_click[1] <= .4:
                        key = 10
                        last_click = None
                    else:
                        last_click = (hit, now)
            elif key != -1:
                last_click = None
            if not pending and key != -1:
                notice = ''
            if key in (ord('x'), ord('X'), ord('d'), curses.KEY_DC) and items and not pending:
                item = items[selected]
                force = key == ord('X')
                if disk and key in (ord('d'), curses.KEY_DC):
                    title, token = '移入回收站', 'YES'
                    detail = f'{item.detail}  {amount(item.size)}  {str(target / item.name)!r}'
                    warning = '目录将连同内容一起移入回收站。不会永久删除。'
                elif not disk and key in (ord('x'), ord('X')):
                    if target is None:
                        notice = '请先按 Enter 展开程序，再选择单个 PID'
                        continue
                    if not item.identity:
                        notice = '无法核实进程身份，操作已禁用'
                        continue
                    token = str(item.identity.pid)
                    title = '强制结束 · SIGKILL' if force else '请求结束 · SIGTERM'
                    detail = f'{clean(item.name)}  {amount(item.size)}  {item.meta!r}'
                    warning = '强制结束无法保存数据。' if force else '未保存的数据可能丢失。'
                else:
                    continue
                if actions.confirm(win, attrs, title, detail, warning, token):
                    pending = True
                    notice = '正在处理 · ' + clean(item.name)
                    Thread(target=actions.perform, args=(disk, target, item, force, completion)).start()
                else:
                    notice = '已取消'
                continue
            if key in (27, ord('q'), 3):
                return
            if key == 9:
                mode = {'both': 'map', 'map': 'list', 'list': 'both'}[mode]
            elif key in (curses.KEY_DOWN, ord('j'), curses.KEY_NPAGE):
                selected = min(max(0, len(items) - 1), selected + (page if key == curses.KEY_NPAGE else 1))
            elif key in (curses.KEY_UP, ord('k'), curses.KEY_PPAGE):
                selected = max(0, selected - (page if key == curses.KEY_PPAGE else 1))
            elif key in (10, 13, curses.KEY_RIGHT) and items and items[selected].target:
                item = items[selected]
                stack.append((target, items, selected, note, summary, start))
                if disk:
                    target = item.target
                    load()
                else:
                    if not note:
                        # Keep the PID list stable while PSS is still pending.
                        stop.set()
                        output = Queue()
                        note = 'RSS 估算 · 可能重复'
                    target = item.name
                    items = sorted(item.target, key=lambda p: p.size, reverse=True)
                    selected = start = 0
            elif key in (curses.KEY_LEFT, curses.KEY_BACKSPACE, 127, 8):
                if stack:
                    stop.set()
                    target, items, selected, note, summary, start = stack.pop()
                    output = Queue()
                    if not note:
                        load()
                elif disk and target != target.parent:
                    target = target.parent
                    load()
            elif disk and key in (ord('/'), ord('~'), ord('.')):
                stack.clear()
                target = {'/': Path('/'), '~': Path.home(), '.': origin}[chr(key)]
                load()
            elif key == ord('r'):
                if not disk:
                    stack.clear()
                    target = None
                load()
    finally:
        sys.stdout.write('\033[?1003l')
        sys.stdout.flush()
        stop.set()


if __name__ == '__main__':
    curses.wrapper(panel, sys.argv[1] == 'disk')
