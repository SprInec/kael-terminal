#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
root=$PWD
. ./libexec/terminal.sh
local_only=0
preview=0
options=()
for arg in "$@"; do
    case "$arg" in
        --local) local_only=1 ;;
        --tui) preview=1; options+=(--dry-run); export KAEL_PLAN_TUI=1 ;;
        --no-tui) export KAEL_NO_TUI=1 ;;
        --dry-run) preview=1; options+=("$arg") ;;
        --headless|--terminal=tabby|--config-only)
            options+=("$arg") ;;
        -h|--help)
            ui_header UPDATE
            ui_section HELP '同步仓库与更新配置'
            ui_item '用法：./update.sh [--dry-run | --tui | --no-tui] [--local] [--config-only] [--headless | --terminal=tabby]'
            ui_item '--no-tui       跳过默认交互确认，直接更新'
            ui_item '--local        使用当前工作树，跳过 Git 同步'
            ui_item '--config-only  仅更新配置'
            ui_item '--tui          分页预览，不合并或部署'
            exit 0 ;;
        *) ui_error "未知参数：$arg"; exit 2 ;;
    esac
done

ui_header UPDATE
if (( !local_only )); then
    if (( !preview )) && ! ui_interactive; then
        trap 'ui_progress clear' EXIT
        ui_progress 1
    fi
    ui_section GIT '检查工作树与上游分支'
    if [[ -n $(git status --porcelain --untracked-files=normal) ]]; then
        ui_error '仓库有本地变更，请先保存。使用 --local 可直接应用当前工作树。'
        exit 1
    fi
    branch=$(git symbolic-ref --short HEAD)
    remote=$(git config --get "branch.$branch.remote") || {
        ui_error '当前分支没有跟踪远程分支，请设置 upstream 或使用 --local。'
        exit 1
    }
    ui_item "$branch  <-  $remote"
    if (( !preview )) && ! ui_interactive; then ui_progress 2; fi
    browse=0
    if ui_interactive && [[ $preview == 0 || ${KAEL_PLAN_TUI:-} == 1 ]]; then
        browse=1
        git fetch --quiet -- "$remote"
    else
        git fetch -- "$remote"
    fi
    revision=$(git rev-parse --verify '@{upstream}^{commit}')
    git merge-base --is-ancestor HEAD "$revision" || {
        ui_error '当前分支无法快进到上游，未修改工作树。'
        exit 1
    }
    if [[ $(git rev-parse HEAD) != "$revision" ]]; then
        if (( !browse )); then
            git --no-pager diff --stat HEAD "$revision"
        fi
        if (( preview )) || ui_interactive; then
            work=$(mktemp -d)
            trap 'rm -rf -- "$work"' EXIT
            mkdir "$work/tree"
            git archive "$revision" | tar -x -C "$work/tree"
            if (( browse )); then
                export KAEL_PLAN_DIFF="$work/diff"
                git --no-pager diff --no-color --stat=160 HEAD "$revision" > "$KAEL_PLAN_DIFF"
            fi
            export KAEL_PLAN_GIT="$branch  ->  ${revision:0:12}"
            if (( preview )); then
                "$work/tree/update.sh" --local "${options[@]}"
                exit
            fi
            ui_review "$work/tree/update.sh" --local "${options[@]}"
            unset KAEL_PLAN_GIT KAEL_PLAN_DIFF
            rm -rf -- "$work"
            ui_execute UPDATE bash -ec '
                . ./libexec/terminal.sh
                ui_progress 3
                ui_section GIT "快进到 ${1:0:12}"
                git merge --ff-only "$1"
                shift
                exec ./update.sh --local "$@"
            ' update "$revision" "${options[@]}"
            trap 'ui_progress clear' EXIT
        fi
        ui_progress 3
        git merge --ff-only "$revision"
        exec ./update.sh --local "${options[@]}"
    fi
fi

ui_section SYNC '读取部署记录与本地配置'
# Reuse the previous deployment mode, including configuration-only installs.
exec ./install.sh update "${options[@]}"
