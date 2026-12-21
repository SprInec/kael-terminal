#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
case "$#" in
    0) ;;
    1) case "$1" in
        --dry-run) ;;
        -h|--help)
            echo '用法：./uninstall.sh [--dry-run]'
            echo '恢复原配置并移除 Kael 专用工具。--dry-run 仅预览。'
            exit 0 ;;
        *) echo "未知参数：$1" >&2; exit 2 ;;
    esac ;;
    *) echo '用法：./uninstall.sh [--dry-run]' >&2; exit 2 ;;
esac
exec "$root/install.sh" uninstall "$@"
