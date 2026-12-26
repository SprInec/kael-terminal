"""Read-only, on-demand tmux resource views. No persistent sampling daemon."""
from collections import deque
import csv
from dataclasses import dataclass
import json
import math
import os
import runpy
from queue import Queue, Empty
from threading import Event, Thread
import curses
from pathlib import Path
import subprocess
import sys
import time
import unicodedata

shortcuts = runpy.run_path(str(Path(__file__).with_name('shortcuts.py')))
try:
    settings = shortcuts['load']()
except (ValueError,OSError):
    settings = {}


def cap(key):
    return shortcuts['label'](settings.get('monitor:'+key,key))


try:
    import psutil
except ImportError:
    psutil = None

NA = '—'


def read(path, default=''):
    try:
        return path.read_text().strip()
    except OSError:
        return default


def numeric(value, scale=1):
    try:
        n = float(value) / scale
        return n if math.isfinite(n) else None
    except (TypeError, ValueError):
        return None


def number(value, unit='', scale=1):
    n = numeric(value, scale)
    if n is not None and unit == ' W' and 0 < n < 0.1:
        return f'{n * 1000:.0f} mW'
    return NA if n is None else f'{n:.1f}{unit}'


@dataclass
class Reading:
    key: str
    name: str
    load: float | None
    used: float | None  # MiB
    total: float | None
    temp: float | None
    power: float | None
    jobs: list  # PID, name, resident MiB, CPU percentage
    cores: tuple = ()
    empty: str = '暂无可见进程'

    @property
    def memory(self):
        if self.total and self.used is not None:
            return self.used * 100 / self.total
        return None


def capacity_text(d):
    scale, unit = (1, 'MiB') if d.used is not None and d.used < 1024 else (1024, 'GiB')
    return f'{number(d.used, scale=scale)} / {number(d.total, scale=scale)} {unit}'


def clean(name):
    return ''.join(ch if ch.isprintable() else ' ' for ch in name).strip()


def nvidia(fields, kind='gpu'):
    try:
        text = subprocess.check_output(
            ['nvidia-smi', f'--query-{kind}={fields}', '--format=csv,noheader,nounits'],
            text=True, errors='replace', timeout=1.5, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return None
    return [row for row in csv.reader(text.splitlines(), skipinitialspace=True)
            if len(row) == len(fields.split(','))]


def amd_processes(slot):
    # DRM memory is accounted per client. A client may own multiple fds.
    if not slot:
        return
    for proc in Path('/proc').glob('[0-9]*'):
        seen = set()
        total = 0
        try:
            for fd in (proc / 'fdinfo').iterdir():
                info = dict(line.split(':', 1) for line in read(fd).splitlines() if ':' in line)
                if info.get('drm-pdev', '').strip() != slot:
                    continue
                client = info.get('drm-client-id')
                if not client or client in seen:
                    continue
                seen.add(client)
                total += int(info.get('drm-memory-vram', '0').split()[0])
        except (OSError, ValueError, IndexError):
            continue
        if total:
            yield (proc.name, clean(read(proc / 'comm')), total / 1024, None)


def gpu_samples(details=True):
    devices = nvidia('index,uuid,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw')
    rows = []
    if devices:
        tasks = nvidia('gpu_uuid,pid,process_name,used_gpu_memory', 'compute-apps') if details else []
        for idx, uuid, name, load, used, total, temp, power in devices:
            jobs = [(pid, clean(Path(cmd).name), numeric(mem), None)
                    for dev, pid, cmd, mem in (tasks or []) if dev == uuid]
            rows.append(Reading(uuid, f'GPU {idx}  ·  {clean(name)}', numeric(load),
                                numeric(used), numeric(total), numeric(temp), numeric(power), jobs,
                                empty='进程查询不可用' if tasks is None else '暂无可见计算进程'))
    if not details and any(d.load is not None for d in rows):
        return rows
    for card in sorted(Path('/sys/class/drm').glob('card[0-9]*')):
        dev = card / 'device'
        if not card.name[4:].isdigit() or not (dev / 'gpu_busy_percent').exists():
            continue
        hw = next((dev / 'hwmon').glob('hwmon*'), dev)
        slot = next((s.split('=', 1)[1] for s in read(dev / 'uevent').splitlines()
                     if s.startswith('PCI_SLOT_NAME=')), '')
        rows.append(Reading(slot or card.name, f'GPU {card.name}  ·  {read(hw / "name")}  {slot}',
                            numeric(read(dev / 'gpu_busy_percent')),
                            numeric(read(dev / 'mem_info_vram_used'), 2**20),
                            numeric(read(dev / 'mem_info_vram_total'), 2**20),
                            numeric(read(hw / 'temp1_input'), 1000),
                            numeric(read(hw / 'power1_average') or read(hw / 'power1_input'), 10**6),
                            list(amd_processes(slot)) if details else [], empty='无可见显存记录或缺少读取权限'))
    return rows


def energy():
    samples = {}
    for package in Path('/sys/class/powercap').glob('intel-rapl:*'):
        if package.name.count(':') == 1:
            try:
                samples[package] = int(read(package / 'energy_uj'))
            except ValueError:
                pass
    return samples


class Cpu:
    def __init__(self):
        self.last, self.stamp = {}, time.monotonic()

    def sample(self, details=True):
        cores = psutil.cpu_percent(percpu=True)
        memory = psutil.virtual_memory()
        sensors = psutil.sensors_temperatures()
        temps = [item.current for key, values in sensors.items()
                 if key in ('coretemp', 'k10temp', 'zenpower', 'cpu_thermal', 'cpu-thermal')
                 for item in values if item.current is not None]
        temp = max(temps, default=None)
        current, now = energy(), time.monotonic()
        power = None
        if current and current.keys() == self.last.keys() and now > self.stamp:
            delta = [val - self.last[key] for key, val in current.items()]
            if min(delta) >= 0:
                power = sum(delta) / (now - self.stamp) / 1e6
        self.last, self.stamp = current, now
        jobs = []
        procs = psutil.process_iter(['pid', 'name', 'memory_info', 'cpu_percent']) if details else ()
        for proc in procs:
            info = proc.info
            if info['memory_info'] and info['cpu_percent'] is not None:
                jobs.append((str(info['pid']), clean(info['name'] or '?'),
                             info['memory_info'].rss / 2**20, info['cpu_percent']))
        load = sum(cores) / len(cores) if cores else None
        return Reading('cpu', f'CPU  ·  {len(cores)} 逻辑核', load,
                       (memory.total - memory.available) / 2**20, memory.total / 2**20,
                       temp, power, jobs, tuple(cores))


def clipped(text, limit):
    used = 0
    for index, char in enumerate(text):
        used += 2 if unicodedata.east_asian_width(char) in 'WF' else 1
        if used > limit:
            return text[:index]
    return text


# Colour roles are independent of the terminal's colour depth.
TEXT, DIM, EDGE, MINT, BLUE, LILAC, GOLD, CORAL, FLASH, LOW, MID, HIGH, EMPTY_BAR = range(13)
# Each adjacent pair of hover colours has an intermediate xterm-256 shade.
HEAT_BASE = 13
HEAT_256 = (111, 80, 79, 114, 149, 191, 221, 215, 208, 209, 203)
PALETTE = (253, 246, 239, 121, 117, 147, 222, 210, 231, 30, 37, 80, 235) + HEAT_256
BASIC = (7, 7, 7, 2, 6, 5, 3, 1, 7, 4, 6, 2, 7) + (4, 6, 6, 2, 2, 2, 3, 3, 3, 1, 1)


def cells(text):
    return sum(2 if unicodedata.east_asian_width(c) in 'WF' else 1 for c in text)


def recent_history(kind):
    # Bar history is per host. Only CPU can seed the detailed device graph.
    cache = Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache')
    try:
        state = json.loads((cache / 'kael-terminal/tmux/telemetry.json').read_text())
        if 0 <= time.monotonic() - state['time'] <= 3:
            return [v for v in state[kind][-20:] if isinstance(v, int) and 0 <= v <= 100]
    except (OSError, KeyError, ValueError, TypeError):
        pass
    return []


def tint(text, colour, bold=False):
    return f'#[fg=#{colour},{"bold" if bold else "nobold"}]{text}'


HOVER_ACCENT = 'b1e969'
HOVER_EMPTY_BAR = '2b3129'
# Fixed scales keep identical samples the same colour across refreshes.
# Temperatures are display bands, not device-specific thermal limits.
HEAT_RAMP = ('79bfff', '60d9cc', HOVER_ACCENT, 'f4d36a', 'ff9e54', 'ff706b')
LOAD_STOPS = (0, 25, 50, 70, 85, 100)
TEMP_STOPS = (30, 45, 60, 70, 80, 90)


def heat_colour(value, stops=LOAD_STOPS):
    if value is None or not math.isfinite(value):
        return 'a5bb8b'
    if value <= stops[0]:
        return HEAT_RAMP[0]
    for i, upper in enumerate(stops[1:]):
        if value <= upper:
            t = (value - stops[i]) / (upper - stops[i])
            start, end = bytes.fromhex(HEAT_RAMP[i]), bytes.fromhex(HEAT_RAMP[i + 1])
            return bytes(round(a + t * (b - a)) for a, b in zip(start, end)).hex()
    return HEAT_RAMP[-1]


def heat_role(value, stops=LOAD_STOPS):
    """Map the same breakpoints as the hover card onto curses colour pairs."""
    if value is None or not math.isfinite(value):
        return DIM
    for i, upper in enumerate(stops[1:]):
        if value <= upper:
            fraction = max(0, value - stops[i]) / (upper - stops[i])
            return HEAT_BASE + 2 * i + round(2 * fraction)
    return HEAT_BASE + len(HEAT_256) - 1


def bar_levels(percent, size):
    if percent is None or not math.isfinite(percent):
        return []
    percent = min(100, max(0, percent))
    ticks = max(int(percent > 0), round(percent * size / 100))
    # The last cell reflects the reading, even when the bar rounds up.
    return [i * 100 / size for i in range(1, ticks)] + ([percent] if ticks else [])


def heat_bar(percent, size):
    if percent is None:
        return ' ' * size
    levels = bar_levels(percent, size)
    return ''.join(tint('▰', heat_colour(v)) for v in levels) + tint('▱' * (size - len(levels)), HOVER_EMPTY_BAR)


def meter(x, percent, size):
    """Positioned runs for summary and process bars, including the empty track."""
    levels = bar_levels(percent, size)
    for i, v in enumerate(levels):
        yield x + i, '▰', heat_role(v)
    if len(levels) < size:
        char, role = (' ', EDGE) if percent is None else ('▱', EMPTY_BAR)
        yield x + len(levels), char * (size - len(levels)), role


def graph(history, width, height):
    """Colour each column by its own sample. Empty space remains neutral."""
    points = list(history)[-width:]
    points = [None] * (width - len(points)) + points
    for y in reversed(range(height)):
        runs = []
        for x, point in enumerate(points):
            ticks = max(1, round(point * height * 8 / 100)) if point and point > 0 else 0
            level = min(8, max(0, ticks - y * 8))
            if level:
                char = ' ▁▂▃▄▅▆▇█'[level]
            else:
                continue
            role = heat_role(point)
            if runs and runs[-1][2] == role and runs[-1][0] + len(runs[-1][1]) == x:
                start, text, _ = runs[-1]
                runs[-1] = start, text + char, role
            else:
                runs.append((x, char, role))
        yield runs


def core_grid(cores, width, *, compact=False, history=()):
    """Position each logical CPU separately in stable, row-major order."""
    digits = max(2, len(str(len(cores) - 1)))
    minimum = (15 if compact else 18) + digits - 2
    columns = min(4 if compact else 8, max(1, width // minimum))
    span = width // columns
    trend_size = 0 if compact else min(10, max(0, span - digits - 12))
    size = span - digits - 8 - (trend_size + 1 if trend_size else 0)
    rows = []
    for base in range(0, len(cores), columns):
        row = []
        for col, load in enumerate(cores[base:base + columns]):
            index = base + col
            pos = col * span
            if compact:
                tone = heat_colour(load)
            else:
                tone = heat_role(load)
            filled = min(size, max(int(load > 0), round(size * load / 100)))
            bar = pos + digits + 1
            row.append((pos, f'{index:0{digits}d}', DIM))
            if filled:
                row.append((bar, '▰' * filled, tone))
            if filled < size:
                row.append((bar + filled, '▱' * (size - filled), EMPTY_BAR))
            if trend_size:
                trace = [sample[index] for sample in list(history)[-trend_size:] if index < len(sample)]
                x = bar + size + 1
                for j, v in enumerate(trace, trend_size - len(trace)):
                    if v and v > 0:
                        row.append((x + j, '▁▂▃▄▅▆▇█'[min(7, round(v * 7 / 100))], heat_role(v)))
            row.append((pos + span - 6, f'{load:3.0f}%', tone))
        rows.append(row)
    return rows


def hover_cores(cores, width, height, now):
    grid = core_grid(cores, width, compact=True)
    colours = {DIM: 'a5bb8b', EMPTY_BAR: HOVER_EMPTY_BAR}
    page_count = max(1, math.ceil(len(grid) / height))
    page = int(now // 3) % page_count
    lines = []
    for row in grid[page * height:(page + 1) * height]:
        line, cursor = '', 0
        for x, text, tone in row:
            line += ' ' * (x - cursor) + tint(text, colours.get(tone, tone), text.endswith('%'))
            cursor = x + cells(text)
        lines.append(line)
    if page_count > 1:
        lines.extend([''] * (height - len(lines)))
    return lines, (f'{page + 1}/{page_count}' if page_count > 1 else '')


def hover_rows(d, history, width, height=14):
    """Only numeric values and fixed labels enter the tmux format stream."""
    cpu = d.key == 'cpu'
    accent = HOVER_ACCENT
    muted, ivory = 'a5bb8b', 'e4ead7'
    memory = '内存' if cpu else '显存'
    size = min(20, max(3, width - 15))
    samples = history[-size:]
    trend = ''.join(tint('▁▂▃▄▅▆▇█'[round(v * 7 / 100)], heat_colour(v)) if v and v > 0 else ' ' for v in samples)
    load = tint('负载  ', muted) + tint(f'{number(d.load, "%"):>6}', heat_colour(d.load), True)
    gap = ' ' * max(1, width - size - 12)
    load += gap + ' ' * (size - len(samples)) + trend
    mem = tint(f'{memory}  ', muted) + tint(f'{number(d.memory, "%"):>6}', heat_colour(d.memory), True)
    mem += gap + heat_bar(d.memory, size)
    temp = number(d.temp, '°C')
    power = number(d.power, ' W')
    heat = heat_colour(d.temp, TEMP_STOPS)
    sensors = tint('温度 ', muted) + tint(temp, heat, True)
    if width >= 25:
        sensors += tint(' ' * max(1, width - cells(temp + power) - 10) + '功耗 ', muted) + tint(power, ivory)
    cap = capacity_text(d)
    capacity = tint('已用 / 总量', muted) + tint(' ' * max(1, width - cells(cap) - 11) + cap, ivory)
    if width < 32:
        capacity = tint(cap, ivory)
    hint = tint('● ', accent) + tint(time.strftime('%H:%M:%S'), muted)
    if width >= 34:
        gap = width - 30
        hint += ' ' * (gap // 2) + tint('低 ', muted)
        hint += ''.join(tint('▰', colour) for colour in HEAT_RAMP)
        hint += tint(' 高', muted) + ' ' * (gap - gap // 2) + tint('点击展开', muted)
    elif width >= 24:
        hint += tint(' ' * (width - 18) + '点击展开', muted)
    if cpu:
        # Prioritise cores on short terminals. Extra pages rotate in place.
        summary = [load, mem, sensors, capacity][:max(0, height - 6)]
        room = max(1, height - len(summary) - 2)
        grid, page = hover_cores(d.cores, width, room, time.monotonic())
        title = f'{len(d.cores)} 逻辑核'
        if page:
            title += '  ' + page
        title = tint(title, accent, True) + tint(' ' + '─' * max(0, width - cells(title) - 1), '48533e')
        return [*summary, title, *grid, hint]
    name = clean(d.name).replace('#', '＃').replace('|', '│')
    detail = tint(clipped(name, width), accent, True)
    return [load, mem, sensors, capacity, detail, hint]


def hover(kind, columns, rows=17):
    history = recent_history(kind)
    if kind == 'cpu':
        if not psutil:
            return ['需要 python3-psutil']
        cpu = Cpu()
        cpu.sample(details=False)
        time.sleep(0.08)
        d = cpu.sample(details=False)
        if history:
            d.load = history[-1]
    else:
        devices = gpu_samples(details=False)
        if not devices:
            return ['暂时无法读取 GPU 数据']
        d = max(devices, key=lambda dev: dev.load if dev.load is not None else -1)
    if not history and d.load is not None:
        history = [min(100, max(0, d.load))]
    width = max(16, min(60 if kind == 'cpu' else 40, columns - 6))
    return hover_rows(d, history, width, max(3, min(14, rows - 3)))


def sample(kind, queue, stop):
    if kind == 'cpu' and not psutil:
        queue.put(([], '需要安装 python3-psutil'))
        return
    cpu = Cpu()
    primed = False
    while not stop.is_set():
        start = time.monotonic()
        try:
            if kind == 'cpu' and not primed:
                cpu.sample()
                primed = True
                if stop.wait(0.15):
                    return
            readings = [cpu.sample()] if kind == 'cpu' else gpu_samples()
            queue.put((readings, '' if readings else 'GPU 数据不可用，请检查驱动与设备权限'))
        except (OSError, ValueError, RuntimeError):
            queue.put(([], '读取失败，正在重试…'))
        stop.wait(max(0.1, 1 - (time.monotonic() - start)))


class Dashboard:
    def __init__(self, kind):
        self.cpu = kind == 'cpu'
        self.data = []
        self.selected = None
        self.message = '正在读取设备…'
        self.history = {}
        self.core_history = deque(maxlen=10)
        self.previous = {}
        self.offset = 0
        self.by_memory = not self.cpu
        self.show_cores = True
        self.cached_body = None
        self.received = self.opened = time.monotonic()
        self.clock = ''
        self.motion = not os.getenv('KAEL_REDUCED_MOTION')

    def update(self, readings, message):
        self.previous = {d.key: d for d in self.data}
        self.data, self.message = readings, message
        self.received = time.monotonic()
        self.clock = time.strftime('%H:%M:%S')
        if not readings:
            self.history.clear()
            self.core_history.clear()
            return
        keys = {d.key for d in readings}
        self.history = {k: v for k, v in self.history.items() if k in keys}
        if self.selected not in keys:
            primary = [d for d in readings if not d.name.startswith('GPU card') and d.load is not None]
            self.selected = max(primary or readings, key=lambda d: d.load or 0).key
            self.opened = self.received
            self.offset = 0
        for item in readings:
            if item.cores:
                if self.core_history and len(self.core_history[-1]) != len(item.cores):
                    self.core_history.clear()
                self.core_history.append(item.cores)
            if item.key not in self.history:
                self.history[item.key] = (deque(recent_history('cpu') if self.cpu else [], 90), deque(maxlen=90))
            loads, memory = self.history[item.key]
            loads.append(item.load)
            memory.append(item.memory)

    def switch(self, step):
        if self.data:
            keys = [d.key for d in self.data]
            self.selected = keys[(keys.index(self.selected) + step) % len(keys)]
            self.offset = 0
            self.opened = time.monotonic()

    def body(self, d, width):
        # Each row consists of positioned runs, so CJK names never shift numbers.
        rows = []
        if d.cores and self.show_cores:
            rows.extend(core_grid(d.cores, width, history=self.core_history))
        gpu = not self.cpu
        jobs = sorted(d.jobs, key=lambda job: job[2 if self.by_memory else 3] or 0, reverse=True)
        bar = min(26, width // 4) if width >= 66 else 0
        right = width - bar - (2 if bar else 0)
        show_cpu = self.cpu and right >= 37
        mem_x = right - 12
        end = mem_x - (10 if show_cpu else 1)
        title = ('显存' if gpu else 'RSS') + (' ↓' if self.by_memory else '')
        header = [(0, '    PID', DIM), (9, '计算进程' if gpu else '进程', MINT),
                  (mem_x, ' ' * (12 - cells(title)) + title, LILAC)]
        if show_cpu:
            header.append((end, '   CPU' + (' ↓' if not self.by_memory else ''), BLUE))
        if bar:
            header.append((width - bar, '占总容量' if self.by_memory else '单核占用', DIM))
        rows.append(header)
        if not jobs:
            rows.append([(0, d.empty, DIM)])
        for pid, name, mem, cpu in jobs:
            amount = number(mem, ' MiB') if mem is None or mem < 1024 else number(mem, ' GiB', 1024)
            share = mem * 100 / d.total if mem is not None and d.total else None
            line = [(0, f'{pid:>7}', DIM), (9, clipped(name, max(0, end - 9)), TEXT),
                    (mem_x, f'{amount:>12}', heat_role(share))]
            if show_cpu:
                line.append((end, f'{cpu:7.1f}%', heat_role(cpu)))
            if bar:
                line.extend(meter(width - bar, share if self.by_memory else cpu, bar))
            rows.append(line)
        return rows, header

    def draw(self, put, w, h, now):
        # Keep the final column free to avoid wrapping at the bottom-right cell.
        width = w - 3
        if width < 28 or h < 8:
            put(0, 0, '请扩大窗口 · q 退出', DIM)
            return 1
        if not self.data:
            put(1, 1, self.message, GOLD)
            put(h - 1, 1, 'q / Esc 关闭', DIM)
            return 1
        d = next(d for d in self.data if d.key == self.selected)
        old = self.previous.get(d.key)
        flash = self.motion and now - self.received < 0.22 and old
        age = (now - self.opened) / 0.52 if self.motion else 1

        def rule(y):
            put(y, 1, '─' * width, EDGE)
            if age < 1:
                x = int((width + 9) * (1 - (1 - age) ** 2)) - 8
                for j, colour in enumerate((LOW, MID, HIGH, MINT, FLASH, MINT, MID, LOW)):
                    if 0 <= x + j < width:
                        put(y, x + j + 1, '━', colour)

        def draw_meter(y, x, reading, length):
            for pos, text, role in meter(x, reading, length):
                put(y, pos, text, role)

        def draw_graph(y, x, history, length, rows):
            for i, runs in enumerate(graph(history, length, rows)):
                for pos, text, role in runs:
                    put(y + i, x + pos, text, role)

        def value(attr, colour):
            return FLASH if flash and getattr(old, attr) != getattr(d, attr) else colour

        index = self.data.index(d)
        badge = f'← {index + 1}/{len(self.data)} →  ' if len(self.data) > 1 else ''
        badge += '● ' + self.clock if width >= 46 else '●'
        put(0, 1, clipped('◆  ' + d.name, width - cells(badge) - 1), MINT if self.cpu else LILAC)
        put(0, 1 + width - cells(badge), badge, MINT)
        if width >= 68:
            x = width - cells(badge) - 19
            if x > cells(d.name) + 4:
                put(0, x, '低', DIM)
                for j in range(len(HEAT_256)):
                    put(0, x + 3 + j, '▰', HEAT_BASE + j)
                put(0, x + 15, '高', DIM)
        rule(1)
        large = width >= 68 and h >= 12
        chart_h = min(7, max(2, h // 5)) if large else 0
        split = width - 33 if large else width
        load = number(d.load, '%')
        memory = '内存' if self.cpu else '显存'
        power = number(d.power, ' W')
        thermal = number(d.temp, '°C')
        temp_colour = heat_role(d.temp, TEMP_STOPS)
        loads, memories = self.history[d.key]
        put(2, 1, '负载', value('load', DIM))
        put(2, 7, load, heat_role(d.load))
        if large:
            visible = [v for v in list(loads)[-split + 2:] if v is not None]
            if visible and split >= 42:
                stats = f'均值 {sum(visible)/len(visible):.0f}%   峰值 {max(visible):.0f}%'
                put(2, split - cells(stats) - 2, stats, DIM)
            else:
                put(2, split - 13, f'{len(visible):>2} 次采样', DIM)
            draw_graph(3, 1, loads, split - 2, chart_h)
            for y in range(2, 3 + chart_h):
                put(y, split, '│', EDGE)
            put(2, split + 2, memory, value('used', DIM))
            put(2, split + 8, number(d.memory, '%'), heat_role(d.memory))
            draw_meter(3, split + 2, d.memory, 30)
            put(4, split + 2, capacity_text(d), TEXT)
            if d.used is not None and d.total is not None:
                free = number(max(0, d.total - d.used), ' GiB', 1024)
                put(2, split + 17, '余 ' + free, DIM)
            if chart_h >= 4:
                draw_graph(5, split + 2, memories, 30, chart_h - 3)
            y = 3 + chart_h
            put(y, 1, '最高温度' if self.cpu else '温度', value('temp', DIM))
            put(y, 11, thermal, temp_colour)
            put(y, split + 2, '封装功耗' if self.cpu else '功耗', DIM)
            put(y, split + 12, power, value('power', GOLD))
        else:
            draw_meter(2, 15, d.load, width - 15)
            put(3, 1, memory, value('used', DIM))
            put(3, 7, number(d.memory, '%'), heat_role(d.memory))
            if width >= 40:
                put(3, 16, capacity_text(d), TEXT)
            put(4, 1, '温度', DIM)
            put(4, 6, thermal, temp_colour)
            put(4, 8 + cells(thermal), f'功耗 {power}', GOLD)
            y = 4
        rule(y + 1)
        start = y + 2
        # Cache sorted and formatted rows across animation frames and scrolling.
        cache_key = (self.received, self.selected, width, self.by_memory, self.show_cores)
        if not self.cached_body or self.cached_body[0] != cache_key:
            self.cached_body = cache_key, self.body(d, width)
        rows, header = self.cached_body[1]
        page = max(1, h - start - 1)
        self.offset = max(0, min(self.offset, len(rows) - page))
        visible_rows = rows[self.offset:self.offset + page]
        if page > 1 and self.offset > rows.index(header):
            visible_rows[0] = header
        if not d.jobs and not d.cores and page >= 5:
            visible_rows = [header] + [[]] * (page // 2 - 1) + [
                [(max(0, (width - cells(d.empty) - 4) // 2), '◇  ' + d.empty, DIM)]]
        for i, row in enumerate(visible_rows):
            for x, text, colour in row:
                put(start + i, x + 1, text, colour)
        footer = f"{cap('q')} 关闭  {cap('Up')}{cap('Down')} 翻阅"
        if self.cpu and width >= 43:
            footer += f"  {cap('s')} 排序"
        if self.cpu and width >= 48:
            footer += f"  {cap('Tab')} " + ('收起核心' if self.show_cores else '展开核心')
        if width >= 68:
            footer += '  — 不可用'
        if len(self.data) > 1 and width >= 50:
            footer += f"  {cap('Left')}{cap('Right')} 切换显卡"
        count = f'{self.offset + 1}–{min(self.offset + page, len(rows))}/{len(rows)}'
        put(h - 1, 1, clipped(footer, width - len(count) - 1), DIM)
        put(h - 1, width - len(count) + 1, count, MINT)
        return page


def palette():
    attrs = [0] * len(PALETTE)
    try:
        curses.curs_set(0)
    except curses.error:
        pass
    if curses.has_colors() and not os.getenv('NO_COLOR'):
        try:
            curses.use_default_colors()
            for i, color in enumerate(PALETTE):
                if curses.COLORS < 256:
                    color = BASIC[i]
                pair = color if curses.COLORS < 256 else i + 1
                if pair < curses.COLOR_PAIRS:
                    curses.init_pair(pair, color, -1)
                    attrs[i] = curses.color_pair(pair)
        except curses.error:
            pass
    for role in (MINT, FLASH, CORAL):
        attrs[role] |= curses.A_BOLD
    return attrs


def monitor(win, kind):
    attrs = palette()
    view = Dashboard(kind)
    stop, results = Event(), Queue()
    worker = Thread(target=sample, args=(kind, results, stop), daemon=True)
    worker.start()
    if hasattr(curses, 'set_escdelay'):
        curses.set_escdelay(40)

    def put(y, x, text, role):
        if 0 <= y < h and 0 <= x < w - 1:
            try:
                win.addstr(y, x, clipped(text, w - x - 1), attrs[role])
            except curses.error:
                pass  # A resize can race the draw.

    dirty = True
    try:
        while True:
            try:
                while True:
                    view.update(*results.get_nowait())
                    dirty = True
            except Empty:
                pass
            now = time.monotonic()
            animated = view.motion and (now - view.opened < 0.52 or now - view.received < 0.22)
            if dirty or animated:
                h, w = win.getmaxyx()
                win.erase()
                page = view.draw(put, w, h, now)
                win.refresh()
                dirty = animated
            win.timeout(33 if animated else 100)
            key = win.getch()
            if settings and key != -1:
                key = shortcuts['kael_key'](chr(key) if 0 <= key < 256 else key, settings, 'monitor')
                if isinstance(key, str):
                    key = ord(key)
            if key in (27, ord('q'), 3):
                break
            if key == -1:
                continue
            dirty = True
            if key in (curses.KEY_LEFT, curses.KEY_RIGHT):
                view.switch(1 if key == curses.KEY_RIGHT else -1)
            elif key == 9 and view.cpu:
                view.show_cores = not view.show_cores
                view.offset = 0
            elif key == ord('s') and view.cpu:
                view.by_memory = not view.by_memory
                view.offset = 0
            elif key == curses.KEY_HOME:
                view.offset = 0
            elif key == curses.KEY_END:
                view.offset = sys.maxsize
            else:
                view.offset += {curses.KEY_UP: -1, curses.KEY_DOWN: 1, ord('j'): 1, ord('k'): -1,
                                curses.KEY_NPAGE: page, curses.KEY_PPAGE: -page}.get(key, 0)
    finally:
        stop.set()


def btop_panel(kind):
    """Run btop with a private configuration, including any changes made on exit."""
    import shutil
    import tempfile

    binary = shutil.which('btop')
    if not binary:
        input('未找到 btop，请安装 btop 后重试。按 Enter 返回。')
        return 1

    # btop 1.4.8 can emit "No boxes shown!" on a process-only mouse
    # update without a CPU clock. Keep CPU below the main boxes when it fits.
    disk = kind == 'disk'
    width, height = shutil.get_terminal_size()
    boxes = 'mem'
    if width >= 60 and height >= 18:
        boxes += ' cpu'
        if not disk and width >= 80 and height >= 24:
            boxes += ' proc'
    with tempfile.TemporaryDirectory(prefix='kael-btop-') as directory:
        config = Path(directory) / 'btop'
        themes = config / 'themes'
        themes.mkdir(parents=True)
        (config / 'btop.conf').write_text(f'''color_theme = "Kael"
theme_background = false
shown_boxes = "{boxes}"
cpu_bottom = true
update_ms = 1000
proc_sorting = "memory"
proc_reversed = false
proc_tree = false
proc_mem_bytes = true
mem_graphs = true
show_swap = true
swap_disk = false
show_disks = {str(disk).lower()}
show_io_stat = true
io_mode = {str(disk).lower()}
io_graph_combined = false
''')
        colours = dict(main_fg='dce5d3', title='b1e969', hi_fg='85e6bd',
                       selected_bg='35482c', selected_fg='dce5d3', inactive_fg='687961',
                       graph_text='dce5d3', proc_misc='85e6bd', mem_box='87bb64',
                       proc_box='73bba1', div_line='57674b')
        ramp = ('79bfff', HOVER_ACCENT, 'ff706b')
        for name in ('used', 'free', 'available', 'cached', 'process'):
            stops = ramp[::-1] if name in ('free', 'available') else ramp
            for stop, colour in zip(('start', 'mid', 'end'), stops):
                colours[f'{name}_{stop}'] = colour
        (themes / 'Kael.theme').write_text(''.join(
            f'theme[{key}]="#{value}"\n' for key, value in colours.items()))
        return subprocess.call([binary], env=dict(os.environ, XDG_CONFIG_HOME=directory))


if __name__ == '__main__':
    if len(sys.argv) == 2 and sys.argv[1] in ('memory', 'disk'):
        sys.exit(btop_panel(sys.argv[1]))
    if len(sys.argv) in (4, 5) and sys.argv[2] == '--hover':
        try:
            rows = hover(sys.argv[1], *map(int, sys.argv[3:]))
        except (OSError, ValueError, RuntimeError):
            rows = ['暂时无法读取设备数据']
        print(int(time.time()), *rows, sep='|')
    else:
        curses.wrapper(monitor, sys.argv[1])
