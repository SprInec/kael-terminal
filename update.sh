#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
local_only=0
preview=0
options=()
for arg in "$@"; do
    case "$arg" in
        --local) local_only=1 ;;
        --dry-run) preview=1; options+=("$arg") ;;
        --headless|--terminal=tabby|--config-only)
            options+=("$arg") ;;
        -h|--help)
            echo '用法：./update.sh [--dry-run] [--local] [--config-only] [--headless | --terminal=tabby]'
            exit 0 ;;
        *) echo "未知参数：$arg" >&2; exit 2 ;;
    esac
done

if (( !local_only )); then
    if [[ -n $(git status --porcelain --untracked-files=normal) ]]; then
        echo '仓库有本地变更，请先保存。使用 --local 可直接应用当前工作树。' >&2
        exit 1
    fi
    branch=$(git symbolic-ref --short HEAD)
    remote=$(git config --get "branch.$branch.remote") || {
        echo '当前分支没有跟踪远程分支，请设置 upstream 或使用 --local。' >&2
        exit 1
    }
    git fetch -- "$remote"
    revision=$(git rev-parse --verify '@{upstream}^{commit}')
    git merge-base --is-ancestor HEAD "$revision" || {
        echo '当前分支无法快进到上游，未修改工作树。' >&2
        exit 1
    }
    if [[ $(git rev-parse HEAD) != "$revision" ]]; then
        git diff --stat HEAD "$revision"
        if (( preview )); then
            work=$(mktemp -d)
            trap 'rm -rf -- "$work"' EXIT
            git archive "$revision" | tar -x -C "$work"
            "$work/update.sh" --local "${options[@]}"
            exit
        fi
        git merge --ff-only "$revision"
        exec ./update.sh --local "${options[@]}"
    fi
fi

# Reuse the previous deployment mode, including configuration-only installs.
exec ./install.sh update "${options[@]}"
