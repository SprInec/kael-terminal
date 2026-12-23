#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$root/libexec/terminal.sh"
case "$#" in
    0) ;;
    1) case "$1" in
        --tui) export KAEL_PLAN_TUI=1; set -- --dry-run ;;
        --dry-run|--no-tui) ;;
        -h|--help)
            ui_header UNINSTALL
            ui_section HELP '恢复原配置并移除 Kael 专用工具'
            ui_item '用法：./uninstall.sh [--dry-run | --tui | --no-tui]'
            ui_item '--no-tui    跳过默认交互确认，直接卸载'
            ui_item '--dry-run   打印恢复与移除清单'
            ui_item '--tui       分页浏览清单，不执行卸载'
            ui_item '保留备份、系统软件包与本地修改。'
            exit 0 ;;
        *) ui_error "未知参数：$1"; exit 2 ;;
    esac ;;
    *) ui_error '用法：./uninstall.sh [--dry-run | --tui | --no-tui]'; exit 2 ;;
esac
exec "$root/install.sh" uninstall "$@"
