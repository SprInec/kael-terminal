"""Read-only completion providers. Emit tab-separated fields, one NUL-terminated batch."""
import os
import re
import select
import shlex
import subprocess
import sys
import time
from pathlib import Path

rows = []


def emit(*fields):
    # Never turn terminal controls or newlines in a filename into a candidate.
    if not fields[0] or not fields[0].isprintable():
        return
    rows.append("\t".join("".join(c if c.isprintable() else " " for c in s) for s in fields))


def hosts(config):
    home = Path.home()
    ssh = home / ".ssh"
    seen, entries = set(), {}

    def parse(path, names=(), depth=0):
        if depth > 8 or path in seen or not path.is_file():
            return
        seen.add(path)
        try:
            lines = path.read_text(errors="replace").splitlines()
        except OSError:
            return
        for line in lines:
            try:
                words = shlex.split(re.sub(r"^(\s*\w+)\s*=\s*", r"\1 ", line), comments=True)
            except ValueError:
                continue
            if len(words) < 2:
                continue
            key, value = words[0].lower(), words[1]
            if key == "host":
                names = [n for n in words[1:] if not re.search(r"[*?!\s]", n) and not n.startswith("-")]
                for name in names:
                    entries.setdefault(name, {})
            elif key == "match":
                names = []
            elif key == "include":
                import glob
                for spec in words[1:]:
                    spec = os.path.expanduser(spec)
                    for included in sorted(glob.glob(str(ssh / spec))):
                        parse(Path(included), names, depth + 1)
            elif key in ("hostname", "user", "port"):
                for name in names:
                    entries[name].setdefault(key, value.replace("%h", name))

    parse(Path(config).expanduser() if config else ssh / "config")
    for name, info in entries.items():
        emit(name, info.get("hostname", name), "配置",
             "  ".join(filter(None, [info.get("user"), info.get("port")])))
    if config:
        return
    for path in (ssh / "known_hosts", Path("/etc/hosts")):
        try:
            lines = path.read_text(errors="replace").splitlines()
        except OSError:
            continue
        for line in lines:
            parts = line.split("#", 1)[0].split()
            if len(parts) < 2:
                continue
            known = path.name == "known_hosts"
            for name in (parts[0].split(",") if known else parts[1:]):
                if name.startswith(("@", "|", "!", "-", "[")) or re.search(r"[*?]", name) or name in entries:
                    continue
                entries[name] = {}
                emit(name, "已知主机" if known else parts[0])


def git(*args):
    return subprocess.check_output(["git", "--no-pager", "--no-optional-locks", *args],
                                   env=dict(os.environ, LC_ALL="C", GIT_TERMINAL_PROMPT="0")).decode(
                                       "utf-8", "surrogateescape")


def git_items(mode):
    if mode in ("switch", "checkout"):
        local = set()
        remotes = {}
        for line in git("for-each-ref", "--format=%(refname)%09%(upstream:track,nobracket)%09%(HEAD)%09%(subject)",
                        "refs/heads", "refs/remotes", "refs/tags").splitlines():
            ref, tracking, head, subject = line.split("\t", 3)
            name = ref.split("/", 2)[2]
            if ref.startswith("refs/heads/"):
                local.add(name)
                track = tracking.replace("ahead ", "↑").replace("behind ", "↓").replace(", ", " ").replace("gone", "上游已删除")
                emit(name, ("当前 " if head == "*" else "") + track, "分支", subject)
            elif ref.startswith("refs/tags/"):
                if mode == "checkout":
                    emit(name, "标签", "标签", subject)
            elif "/" in name and not name.endswith("/HEAD"):
                short = name.split("/", 1)[1]
                remotes[short] = None if short in remotes else name
        for short, remote in remotes.items():
            if remote and short not in local:
                emit(short, remote.split("/")[0], "远程分支", remote)
        if mode == "switch":
            return
    if mode in ("checkout", "paths"):
        for name in git("ls-files", "-z", "--cached", "--", ".").split("\0"):
            if name:
                emit(name, "路径", "路径")
    elif mode in ("add", "restore", "staged"):
        prefix = git("rev-parse", "--show-prefix").rstrip("\n")
        records = iter(git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ".").split("\0"))
        for record in records:
            if not record:
                continue
            state, name = record[:2], record[3:]
            if any(code in state for code in "RC"):
                next(records, None)
            code = state[0 if mode == "staged" else 1]
            if code == " " or (state == "??" and mode != "add"):
                continue
            emit(name.removeprefix(prefix), "新增" if state == "??" else
                 {"M": "已修改", "D": "已删除", "R": "已重命名", "A": "已添加", "U": "冲突"}.get(code, state),
                 "A" if state == "??" else code)
    elif mode in ("show", "stash"):
        args = ["log", "-100", "--format=%h%x09%s%x09%an · %ar"] if mode == "show" else [
            "stash", "list", "--format=%gd%x09%gs%x09%ar"]
        for line in git(*args).splitlines():
            name, subject, detail = line.split("\t", 2)
            emit(name, subject, mode, detail)


def adb_run(device, *args):
    # Detect transport loss on slow queries. Closing the ZLE pipe cancels both
    # children, including when a preview is superseded by a new selection.
    children = []
    pipe = select.poll()
    pipe.register(sys.stdout, select.POLLERR | select.POLLHUP)
    start = time.monotonic()
    try:
        proc = subprocess.Popen(["adb", *device, *args], stdout=subprocess.PIPE)
        children.append(proc)
        while time.monotonic() - start < 1.2:
            try:
                data, _ = proc.communicate(timeout=.03)
                if proc.returncode:
                    raise OSError("adb failed")
                return data.decode(errors="replace")
            except subprocess.TimeoutExpired:
                if pipe.poll(0):
                    raise OSError("cancelled")
                if args[0] == "shell" and time.monotonic() - start > .16:
                    if len(children) == 1:
                        children.append(subprocess.Popen(["adb", *device, "wait-for-disconnect"],
                                                         stdout=subprocess.DEVNULL))
                    elif children[1].poll() == 0:
                        raise OSError("disconnected")
        raise TimeoutError
    finally:
        for proc in children:
            if proc.poll() is None:
                proc.kill()
            proc.wait()


def device_size(size):
    for unit in ("kb", "mb", "gb", "tb"):
        size /= 1024
        if size < 1024 or unit == "tb":
            precision = 3 if size < 0.01 else 2
            return f"{size:.{precision}f}".rstrip("0").rstrip(".") + " " + unit


def device_time(value):
    match = re.match(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", value)
    return match[0] if match else "不可用"


def adb_items(mode, target, device):
    if mode == "devices":
        for line in adb_run(device, "devices", "-l").splitlines():
            parts = line.split()
            if len(parts) < 2 or parts[0] in ("List", "*"):
                continue
            serial, state = parts[:2]
            model = next((x[6:] for x in parts if x.startswith("model:")), "")
            link = "AVD" if serial.startswith("emulator-") else "TCP" if ":" in serial else "USB"
            label = {"device": "在线", "unauthorized": "未授权", "offline": "离线"}.get(state, state)
            emit(serial, f"{link}  {label}", state, model)
        return
    if mode == "commands":
        commands = {"cd", "pwd", "echo", "ls", "cat", "getprop", "pm", "am", "dumpsys", "logcat", "id"}
        for word in adb_run(device, "shell", "ls -1 /system/bin /vendor/bin /bin 2>/dev/null; true").splitlines():
            if re.fullmatch(r"[\w.+-]+", word):
                commands.add(word)
        for word in sorted(commands):
            emit(word)
        return
    if not target.startswith("/"):
        target = "./" + target
    quoted = "'" + target.replace("'", "'\\''") + "'"
    if mode == "metadata":
        # Some Android stat versions lack birth time (%w). Keep mtime (%y)
        # independently available and never substitute inode change time (%z).
        command = (f"LC_ALL=C ls -ld {quoted} && "
                   f"{{ stat -c '%y' {quoted} 2>/dev/null; "
                   f"stat -c '%w' {quoted} 2>/dev/null || true; }}")
        lines = adb_run(device, "shell", command).splitlines()
        parts = lines[0].split() if lines else []
        if len(parts) >= 5:
            emit("类型  " + {"d": "目录", "l": "符号链接", "-": "文件"}.get(parts[0][:1], "其他"))
            if parts[4].isdigit():
                emit("大小  " + device_size(int(parts[4])))
            emit("权限  " + parts[0])
            emit("属主  " + parts[2])
            emit("创建时间  " + device_time(lines[2] if len(lines) > 2 else ""))
            emit("更改时间  " + device_time(lines[1] if len(lines) > 1 else ""))
        return
    for name in adb_run(device, "shell", ("ls -1Ap " if mode == "hidden" else "ls -1p ") + quoted).splitlines():
        if name.rstrip("/") not in ("", ".", "..") and "/" not in name.rstrip("/"):
            emit(name)


if __name__ == "__main__":
    try:
        provider, mode, *options = sys.argv[1:]
        if provider == "ssh":
            hosts(mode)
        elif provider == "git":
            git_items(mode)
        elif provider == "adb":
            adb_items(mode, options[0], options[1:])
        sys.stdout.buffer.write(("\n".join(rows) + "\0").encode())
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit(1)
