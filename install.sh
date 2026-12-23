#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$root/libexec/terminal.sh"
review=1
for arg in "$@"; do
    case "$arg" in
        --no-tui) export KAEL_NO_TUI=1 ;;
        --dry-run|--tui|--help|-h|doctor) review=0 ;;
    esac
done
for python in python3 /usr/bin/python3; do
    if "$python" -c 'import sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; then
        if [ "$review" = 1 ]; then
            ui_review "$python" -B "$root/libexec/deploy.py" "$@"
            case ${1:-} in
                rollback) title=ROLLBACK ;;
                uninstall) title=UNINSTALL ;;
                update) title=UPDATE ;;
                *) title=INSTALL ;;
            esac
            ui_execute "$title" "$python" -B "$root/libexec/deploy.py" "$@"
        fi
        exec "$python" -B "$root/libexec/deploy.py" "$@"
    fi
done
ui_error '部署配置需要 Python 3.10 或更新版本，请先将满足要求的 python3 加入 PATH。'
exit 1
