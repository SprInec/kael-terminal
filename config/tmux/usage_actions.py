"""Explicit, single-target actions for the MEM and DSK inspectors."""
import curses
from dataclasses import dataclass
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess

from monitor import GOLD, TEXT, CORAL, MINT, clipped


@dataclass(frozen=True)
class Process:
    pid: int
    started: int
    executable: str


def process_identity(directory):
    # comm may contain spaces or a closing parenthesis. Field 22 is starttime.
    fields = (directory / 'stat').read_bytes().rsplit(b') ', 1)[1].split()
    return Process(int(directory.name), int(fields[19]), os.readlink(directory / 'exe'))


def signal_process(identity, force):
    if not identity or identity.pid <= 1:
        raise ValueError('无法确认进程身份')
    if not hasattr(os, 'pidfd_open') or not hasattr(signal, 'pidfd_send_signal'):
        raise ValueError('系统缺少 pidfd 支持，未发送信号')
    # Keep the PID pinned across the final identity check and delivery.
    fd = os.pidfd_open(identity.pid)
    try:
        directory = Path('/proc') / str(identity.pid)
        if directory.stat().st_uid != os.geteuid():
            raise ValueError('仅允许操作当前用户的进程')
        if process_identity(directory) != identity:
            raise ValueError('进程已变化，请刷新')
        pid = os.getpid()
        while pid > 1:
            if pid == identity.pid:
                raise ValueError('不能结束当前面板或其父进程')
            pid = int((Path('/proc') / str(pid) / 'stat').read_bytes().rsplit(b') ', 1)[1].split()[1])
        signal.pidfd_send_signal(fd, signal.SIGKILL if force else signal.SIGTERM)
    finally:
        os.close(fd)


def file_identity(info):
    return info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mode


def trash(path, identity):
    gio = shutil.which('gio')
    if not gio:
        raise ValueError('未找到 gio，无法移入回收站')
    if not path.is_absolute() or path.parent.resolve(strict=True) != path.parent:
        raise ValueError('路径已变化，请刷新')
    info = path.lstat()
    if file_identity(info) != identity:
        raise ValueError('文件或目录已变化，请刷新')
    if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode)):
        raise ValueError('不支持此文件类型')
    # Keep links as links. Never resolve their destination for deletion.
    if path.parent == Path('/') or (not stat.S_ISLNK(info.st_mode) and path.is_mount()):
        raise ValueError('不能移除根目录下的顶层项目或挂载点')
    data = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
    for keep in (Path.home(), Path.cwd(), data / 'Trash'):
        if keep.resolve().is_relative_to(path):
            raise ValueError('不能移除家目录、当前目录、回收站或其上级')
    if path.is_relative_to(data / 'Trash'):
        raise ValueError('该项目已在回收站中')
    if file_identity(path.lstat()) != identity:
        raise ValueError('目标已变化，请刷新')
    result = subprocess.run([gio, 'trash', '--', str(path)], stdout=subprocess.DEVNULL,
                            stderr=subprocess.PIPE, text=True, errors='replace')
    if result.returncode:
        raise ValueError(result.stderr.strip() or '无法移入回收站')


def confirm(win, attrs, title, detail, warning, token):
    """Require the complete target to fit on screen before enabling confirmation."""
    entered = ''
    target = detail
    win.timeout(-1)
    while True:
        h, w = win.getmaxyx()
        win.erase()
        if w < 42 or h < 10:
            return False
        def line(y, text, role):
            win.addstr(y, 3, clipped(text, w - 6), attrs[role])
        line(1, title, CORAL)
        detail = target
        y = 3
        while detail and y < h - 5:
            part = clipped(detail, w - 6)
            line(y, part, TEXT)
            detail = detail[len(part):]
            y += 1
        if detail:
            line(h - 3, '目标显示不全，请放大窗口后重试', GOLD)
            win.refresh()
            win.getch()
            return False
        line(h - 5, warning, GOLD)
        line(h - 3, f'输入 {token} 后按 Enter 确认 · Esc 取消', TEXT)
        line(h - 2, '› ' + entered + '▏', MINT)
        win.refresh()
        key = win.getch()
        if key in (27, 3, ord('q'), curses.KEY_RESIZE):
            return False
        if key == curses.KEY_MOUSE:
            try:
                curses.getmouse()
            except curses.error:
                pass
        elif key in (10, 13, curses.KEY_ENTER):
            return entered == token
        elif key in (127, 8, curses.KEY_BACKSPACE):
            entered = entered[:-1]
        elif 32 <= key <= 126 and len(entered) <= len(token):
            entered += chr(key)


def perform(disk, target, item, force, output):
    """Post completion to the UI, including failures on stale selections."""
    try:
        if disk:
            trash(target / item.name, item.identity)
            message = f'已移入回收站 · {item.name} · 清空回收站后释放空间'
        else:
            signal_process(item.identity, force)
            message = f'已发送 {"SIGKILL" if force else "SIGTERM"} · {item.name}'
    except (OSError, ValueError, IndexError) as error:
        output.put((False, str(error)))
    else:
        output.put((True, message))
