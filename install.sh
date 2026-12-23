#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$root/libexec/terminal.sh"
for python in python3 /usr/bin/python3; do
    if "$python" -c 'import sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; then
        exec "$python" -B "$root/libexec/deploy.py" "$@"
    fi
done
ui_error '部署配置需要 Python 3.10 或更新版本，请先将满足要求的 python3 加入 PATH。'
exit 1
