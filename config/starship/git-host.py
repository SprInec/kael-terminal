#!/usr/bin/env python3
"""Render the Git prompt module and explain its visible symbols."""
import os
import re
import subprocess
import sys
from urllib.parse import urlsplit

PROVIDERS = {"GitLab": "", "GitHub": ""}
FILES = {"!": "未暂存", "+": "已暂存", "?": "未跟踪",
         "»": "已重命名", "−": "已删除", "=": "冲突"}
COLOR = re.compile(r"\x1b\[[0-9;]*m")


def git(*args):
    result = subprocess.run(["git", *args], capture_output=True, text=True)
    return result.stdout.rstrip("\n") if result.returncode == 0 else ""


def provider_icon():
    branch = git("symbolic-ref", "--quiet", "--short", "HEAD")
    entries = git("config", "--null", "--get-regexp", r"^(branch\..*\.(remote|merge)|remote\..*\.url)$")
    config = {}
    remotes = []
    for record in entries.split("\0"):
        key, separator, value = record.partition("\n")
        if separator:
            config[key] = value
            match = re.fullmatch(r"remote\.(.+)\.url", key)
            if match and match[1] not in remotes:
                remotes.append(match[1])
    remote = config.get(f"branch.{branch}.remote")
    if not branch or not config.get(f"branch.{branch}.merge") or remote == "." or remote not in remotes:
        return
    url = git("remote", "get-url", "--", remote)
    if "://" in url:
        try:
            host = urlsplit(url).hostname or ""
        except ValueError:
            return
    else:
        match = re.fullmatch(r"(?:[^/@:]+@)?([^/:]+):.+", url)
        host = match[1] if match else ""
    for provider, icon in PROVIDERS.items():
        if re.search(r"(?:^|[.-])" + provider + r"(?:[.-]|$)", host, re.I):
            return icon


def legend(value, colored):
    def paint(text, color):
        return f"\033[1;{color}m{text}\033[0m" if colored else text

    def row(label, text):
        return f"    {paint(label, 36) if label else '    '}  │  {text}"

    files = [icon for icon in value if icon in FILES]
    for i in range(0, len(files), 3):
        cells = [f"{paint(icon, 31)}  {FILES[icon]}" + "  " * (4 - len(FILES[icon])) for icon in files[i:i + 3]]
        yield row("文件" if not i else "", "  ".join(cells).rstrip())
    if "$" in value:
        yield row("储藏", f"{paint('$', 31)}  有 git stash 记录")
    sync = re.search(r"⇕?⇡\s*\d+(?:⇣\s*\d+)?|⇣\s*\d+", value)
    if sync:
        counts = re.findall(r"([⇡⇣])\s*(\d+)", sync[0])
        detail = "，".join(f"{'领先' if arrow == '⇡' else '落后'} {n}" for arrow, n in counts)
        if "⇕" in sync[0]:
            detail = "分叉，" + detail
        yield row("同步", f"{paint(sync[0], 31)}  {detail} 个提交")
    for name, icon in PROVIDERS.items():
        if icon in value:
            yield row("远端", f"{paint(icon, 31)}  {name}")


def explain(args):
    # Use the rendered module so --path, counts and icons match this exact prompt.
    result = subprocess.run(["starship", *args], stdout=subprocess.PIPE, text=True)
    for line in result.stdout.splitlines(keepends=True):
        sys.stdout.write(line)
        value, separator, description = COLOR.sub("", line).rpartition(" - ")
        if separator and description.strip() in ("Git 图例", "Symbol representing the state of the repo"):
            for entry in legend(value.strip(), bool(COLOR.search(line))):
                print(entry)
    return result.returncode


def main():
    result = subprocess.run(
        ["starship", "module", "git_status"],
        env={**os.environ, "STARSHIP_SHELL": "fish"},
        capture_output=True, text=True, check=True,
    )
    status = COLOR.sub("", result.stdout).strip()
    icon = provider_icon() or ""
    if status:
        print(f"[{status}]" + (f" {icon}" if icon else ""))
    elif icon:
        print(icon)


if __name__ == "__main__":
    if sys.argv[1:2] == ["explain"]:
        sys.exit(explain(sys.argv[1:]))
    main()
