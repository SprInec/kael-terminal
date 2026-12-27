#!/usr/bin/env bash
set -Eeuo pipefail
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$root/libexec/terminal.sh"
desktop=1
terminal=tabby
dry_run=0
use_apt=1
incremental=0
for argument in "$@"; do
    case "$argument" in
        --incremental) incremental=1; use_apt=0 ;;
        --headless) desktop=0 ;;
        --terminal=tabby) terminal=${argument#*=} ;;
        --tui) dry_run=1; export KAEL_PLAN_TUI=1 ;;
        --dry-run) dry_run=1 ;;
        --no-tui) export KAEL_NO_TUI=1 ;;
        --skip-apt) use_apt=0 ;;
        --with-sshub) : ;; # SSHub is now built by default; keep old commands working.
        -h|--help)
            ui_header BOOTSTRAP
            ui_section HELP '安装工具与配置'
            ui_item '用法：./bootstrap.sh [--terminal=tabby] [--headless] [--dry-run | --tui | --no-tui] [--skip-apt]'
            ui_item '--headless    跳过桌面、字体与插件'
            ui_item '--skip-apt    使用已安装的系统依赖'
            ui_item '--no-tui      跳过默认交互确认，直接执行'
            ui_item '--dry-run     打印计划，不执行安装'
            ui_item '--tui         分页浏览计划，不执行安装'
            exit 0
            ;;
        *) ui_error "未知参数：$argument"; exit 2 ;;
    esac
done

if (( !dry_run )) && ui_interactive; then
    # A minimal bootstrap host may still need APT to supply Python.
    if "$root/install.sh" --help >/dev/null 2>&1; then
        ui_review bash "$root/bootstrap.sh" "$@"
    else
        printf '部署预览不可用。先安装系统依赖并继续安装？[y/N] '
        read -r answer && [[ $answer == [yY] ]] || exit 0
        export KAEL_NO_TUI=1
    fi
fi
if (( !dry_run )); then ui_execute BOOTSTRAP bash "$root/bootstrap.sh" "$@"; fi
if (( incremental )); then ui_header UPDATE; else ui_header BOOTSTRAP; fi
machine=$(uname -m)
mode=Tabby
(( desktop )) || mode=Headless
intent=执行
(( !dry_run )) || intent=预览
ui_section HOST "$intent  /  $mode  /  $machine"
if [[ $(uname -s) != Linux || $machine != x86_64 && $machine != aarch64 ]]; then
    ui_error 'Bootstrap 支持 Ubuntu / Debian 系 Linux 的 x86_64 和 aarch64。'
    exit 1
fi
if (( use_apt )) && ! command -v apt-get >/dev/null; then
    ui_error '未找到 apt-get。请按 README 手动安装系统依赖，再使用 --skip-apt。'
    exit 1
fi

sudo_cmd=()
if (( EUID != 0 )); then
    sudo_cmd=(sudo)
fi
packages=(ca-certificates curl git zsh zsh-autosuggestions zsh-syntax-highlighting vim
          python3 python3-psutil python3-tomli python3-yaml build-essential autoconf automake bison pkg-config patch
          libevent-dev libncurses-dev zlib1g-dev libpng-dev ncurses-bin ncurses-term
          file fd-find ripgrep jq tree unzip xz-utils util-linux
          libdbus-1-dev libglib2.0-bin openssh-client perl)
if (( desktop )); then
    packages+=(fontconfig fonts-liberation xclip wl-clipboard chafa python3-pil)
fi
tabby_version=1.0.238
rust_version=1.97.1
rust_minimum=1.90.0
release_manifest="$root/libexec/releases.tsv"
deploy_args=(--bootstrap --tudo-official --terminal "$terminal")
if (( !desktop )); then
    deploy_args+=(--headless)
fi
data="${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal"
if (( incremental )); then
    deploy_args+=(--incremental)
fi

# Hash build inputs independently so a change to one tool cannot rebuild the others.
registry=
declare -A fingerprints
builds=()
for component in tmux gitoui sshub; do
    digest=$(cd "$root/vendor/$component" &&
        find . -type f ! -name '*.md' -print0 | sort -z | xargs -0 sha256sum | sha256sum)
    fingerprints[$component]=${digest%% *}
    stamp="$data/bin/$component.inputs"
    if (( !incremental )) || [[ ! -x $data/bin/$component || ! -f $stamp ||
        $(cat "$stamp") != "${fingerprints[$component]}" ]]; then
        builds+=("$component")
    fi
done
if (( desktop )); then
    plugins="$root/config/tabby/plugins"
    hash=$(cd "$plugins" && sha256sum package.json package-lock.json | sha256sum)
    registry="$data/opt/tabby-plugins-${hash%% *}"
fi
# Share the exact preview with the optional file browser, without a temp file.
plan_item() {
    KAEL_PLAN_ITEMS+="$1 $2"$'\n'
}

if (( dry_run )); then
    export KAEL_PLAN_ITEMS=''
    show_plan=1
    if ui_interactive && [[ ${KAEL_REVIEW:-} == 1 || ${KAEL_PLAN_TUI:-} == 1 ]]; then
        show_plan=0
    fi
    if (( show_plan )); then ui_section PLAN '系统依赖与工具'; fi
    if (( use_apt )); then
        for package in "${packages[@]}"; do plan_item APT "$package"; done
        if (( show_plan && ui_tty )); then
            ui_item "APT  /  ${#packages[@]} 个软件包"
            printf '%s\n' "${packages[*]}" | fold -s -w "$((ui_cols > 12 ? ui_cols - 6 : 20))" | sed 's/^/    /'
        elif (( show_plan )); then
            printf 'APT 依赖：%s\n' "${packages[*]}"
        fi
    fi
    while read -r tool arch checksum url; do
        [[ $arch == "$machine" ]] || continue
        if [[ $tool == tabby ]] && (( !desktop || !use_apt )); then continue; fi
        if (( incremental )) && [[ -d $data/opt/$tool-$checksum ]]; then continue; fi
        plan_item 工具 "$tool  $url"
        (( show_plan )) || continue
        if (( incremental )); then
            ui_item "检查工具 $tool"
        elif (( ui_tty )); then
            version_path=${url%/*}
            printf '    %-12s %s\n' "$tool" "${version_path##*/}"
        else
            printf '%s %s\n' "$tool" "$url"
        fi
    done < "$release_manifest"
    if (( show_plan && !incremental )); then
        ui_item "优先复用 Rust/Cargo $rust_minimum+，否则自动安装 Kael 专用工具链 $rust_version。"
    fi
    for component in "${builds[@]}"; do
        plan_item 构建 "$component"
        (( !show_plan )) || ui_item "需要构建 $component"
    done
    plan_item 安装 'Codex CLI（官方独立版 latest → ~/.local/bin/codex）'
    (( !show_plan )) || ui_item '检查并按需安装 Codex CLI（官方独立版 latest → ~/.local/bin/codex）'
    if [[ -n $registry ]]; then
        if [[ -d $registry ]]; then
            deploy_args+=(--tabby-modules "$registry/node_modules")
        else
            plan_item 安装 'Tabby 插件依赖'
            (( !show_plan )) || ui_item '需要安装 Tabby 插件依赖'
        fi
    fi
    exec "$root/install.sh" --dry-run "${deploy_args[@]}"
fi

# Keep APT's authentication checks and refuse removals, including for local debs.
apt_install() {
    local status
    "${sudo_cmd[@]}" apt-get install -y --no-remove -o Acquire::Retries=3 \
        -o DPkg::Lock::Timeout=60 "$@" || {
        status=$?
        ui_error 'APT 安装失败。请检查上方的软件包、软件源或锁错误，修复后重新运行 bootstrap.sh。'
        ui_error '可用 --dry-run 查看依赖清单。仅在依赖已备齐时使用 --skip-apt（桌面模式还需预装 Tabby）。'
        return "$status"
    }
}

trap 'ui_progress clear' EXIT
ui_progress 5
stage='更新 APT 软件包索引'
trap 'status=$?; if (( BASH_SUBSHELL == 0 )); then ui_error "安装失败（$stage，退出码 $status）。"; fi; exit "$status"' ERR
if (( use_apt )); then
    if (( EUID != 0 )) && ! command -v sudo >/dev/null; then
        ui_error '安装系统依赖需要 sudo。也可在备齐系统依赖后使用 --skip-apt。'
        exit 1
    fi
    # An unrelated repository can fail while required packages remain available.
    ui_section APT "$stage"
    "${sudo_cmd[@]}" apt-get update -o Acquire::Retries=3 || {
        status=$?
        if (( status != 100 )); then
            ui_error "更新 APT 软件包索引失败（退出码 $status），已停止安装。"
            exit "$status"
        fi
        ui_warning 'apt-get update 返回 100，将尝试使用本机可用的索引安装依赖，索引可能已过期。'
        ui_warning '如出现 NO_PUBKEY，请按对应软件源的官方说明修复签名密钥。脚本不会修改软件源或关闭签名校验。'
    }
    ui_progress 10
    stage='安装系统依赖'
    ui_section APT "$stage"
    apt_install "${packages[@]}"
fi
if [[ " ${builds[*]} " == *" sshub "* ]] && { ! command -v pkg-config >/dev/null || ! pkg-config --exists dbus-1; }; then
    ui_error '构建 SSHub 需要 pkg-config 和 libdbus-1-dev。'
    exit 1
fi

ui_progress 20
stage='检查部署环境'
ui_section ENV "$stage"
if ! command -v zsh >/dev/null; then
    ui_error '未找到 zsh，请先安装并确保它在 PATH 中。'
    exit 1
fi
if (( desktop && !use_apt && !incremental )) && ! command -v tabby >/dev/null; then
    ui_error '使用 --skip-apt 时请预装 Tabby，或同时指定 --headless。'
    exit 1
fi

"$root/install.sh" --help >/dev/null

stage='准备安装目录'
cache="${XDG_CACHE_HOME:-$HOME/.cache}/kael-terminal/downloads"
mkdir -p "$data/bin" "$data/opt" "$cache"
exec 9>"$data/bootstrap.lock"
flock 9
work=$(mktemp -d "$data/.bootstrap.XXXXXX")
trap 'ui_progress clear; rm -rf -- "$work"' EXIT

download() {
    local url=$1 expected=$2 archive=$3
    if [[ -f $archive ]] &&
       printf '%s  %s\n' "$expected" "$archive" | sha256sum --check --status; then
        return
    fi
    ui_item "下载 ${url##*/}"
    curl --fail --silent --show-error --location --retry 2 --connect-timeout 15 \
        --output "$work/download" "$url"
    if ! printf '%s  %s\n' "$expected" "$work/download" | sha256sum --check --status; then
        ui_error "SHA-256 校验失败：$url"
        return 1
    fi
    mv -fT -- "$work/download" "$archive"
}

rust_ready() {
    local tool version
    for tool in rustc cargo; do
        version=$("$tool" --version 2>/dev/null) || return 1
        [[ $version =~ ^$tool[[:space:]]+([0-9]+\.[0-9]+\.[0-9]+) ]] || return 1
        printf '%s\n' "$rust_minimum" "${BASH_REMATCH[1]}" | sort -VC || return 1
    done
}

prepare_rust() {
    local cargo_bin="${CARGO_HOME:-$HOME/.cargo}/bin"
    if rust_ready; then
        return
    fi
    if [[ -x $cargo_bin/rustc && -x $cargo_bin/cargo ]] && PATH="$cargo_bin:$PATH" rust_ready; then
        export PATH="$cargo_bin:$PATH"
        return
    fi

    # Keep rustup's proxies and default toolchain separate from the user's.
    local base="$data/opt/rust" host="$machine-unknown-linux-gnu" checksum
    local bin="$base/rustup/toolchains/$rust_version-$host/bin"
    if [[ ! -x $bin/rustc || ! -x $bin/cargo ]] || ! PATH="$bin:$PATH" rust_ready; then
        echo "自动安装 Rust 和 Cargo $rust_version（仅用于 Kael 构建）"
        case "$machine" in
            x86_64) checksum=20a06e644b0d9bd2fbdbfd52d42540bdde820ea7df86e92e533c073da0cdd43c ;;
            aarch64) checksum=e3853c5a252fca15252d07cb23a1bdd9377a8c6f3efa01531109281ae47f841c ;;
        esac
        local installer="$cache/rustup-init-1.28.2-$host"
        download "https://static.rust-lang.org/rustup/archive/1.28.2/$host/rustup-init" "$checksum" "$installer"
        install -m 755 "$installer" "$work/rustup-init"
        CARGO_HOME="$base/cargo" RUSTUP_HOME="$base/rustup" RUSTUP_INIT_SKIP_PATH_CHECK=yes \
            "$work/rustup-init" -y --no-modify-path --profile minimal \
            --default-host "$host" --default-toolchain "$rust_version" >/dev/null
    fi
    export PATH="$bin:$PATH"
    if ! rust_ready; then
        ui_error "无法使用 Rust 和 Cargo $rust_version，请检查 $bin。"
        return 1
    fi
}

stage='准备 Rust 和 Cargo'
ui_progress 25
ui_section RUST "$stage"
if [[ " ${builds[*]} " == *" gitoui "* || " ${builds[*]} " == *" sshub "* ]]; then
    prepare_rust
fi

link_command() {
    local target=$1 name=$2
    link_if_changed "$target" "$data/bin/$name"
}

link_if_changed() {
    if [[ $(readlink "$2" || :) == "$1" ]]; then return; fi
    ln -sfnT -- "$1" "$2"
}

install_binary() {
    local name=$1 destination=$2 build=$3
    local -a matches=()
    mapfile -d '' -t matches < <(find "$build" -type f -name "$name" -print0)
    if (( ${#matches[@]} != 1 )); then
        ui_error "压缩包中找不到唯一的可执行文件：$name"
        return 1
    fi
    install -m 755 "${matches[0]}" "$destination"
}

ui_section TOOLS '检查工具与下载缓存'
tool_count=$(awk -v arch="$machine" -v tabby="$((desktop && use_apt))" '
    $2 == arch && (tabby || $1 != "tabby") {n++} END {print n+0}' "$release_manifest")
tool_index=0
while read -r tool architecture checksum url; do
    [[ $architecture == "$machine" ]] || continue
    if [[ $tool == tabby ]] && (( !desktop || !use_apt )); then continue; fi
    ui_progress "$((30 + 25 * tool_index / tool_count))"
    ((++tool_index))
    stage="安装 $tool"
    if [[ $tool == tabby ]]; then
        if [[ $(dpkg-query -W -f='${Version}' tabby-terminal 2>/dev/null || :) == "$tabby_version" ]] &&
           command -v tabby >/dev/null; then
            continue
        fi
    fi
    asset="$cache/${url##*/}"
    if [[ $tool == tabby ]]; then
        download "$url" "$checksum" "$asset"
        apt_install "$asset"
        continue
    fi

    release="$data/opt/$tool-$checksum"
    if [[ ! -d $release ]]; then
        download "$url" "$checksum" "$asset"
        extraction="$work/$tool-extracted"
        staged="$work/$tool"
        mkdir "$extraction" "$staged"
        case "$asset" in
            *.zip) unzip -q "$asset" -d "$extraction" ;;
            *) tar -xf "$asset" -C "$extraction" ;;
        esac
        case "$tool" in
            node)
                cp -a "$extraction"/node-v*/. "$staged/"
                ;;
            yazi)
                install_binary yazi "$staged/yazi" "$extraction"
                install_binary ya "$staged/ya" "$extraction"
                ;;
            ouch)
                install_binary ouch "$staged/ouch" "$extraction"
                source_dir="$extraction/ouch-$machine-unknown-linux-musl"
                install -Dm 644 "$source_dir/completions/_ouch" "$staged/completions/_ouch"
                for page in ouch ouch-compress ouch-decompress ouch-list; do
                    install -Dm 644 "$source_dir/man/$page.1" "$staged/man/man1/$page.1"
                done
                ;;
            *) install_binary "$tool" "$staged/$tool" "$extraction" ;;
        esac
        mv -T -- "$staged" "$release"
    fi
    case "$tool" in
        node)
            link_command "$release/bin/node" node
            link_command "$release/bin/npm" npm
            ;;
        yazi)
            link_command "$release/yazi" yazi
            link_command "$release/ya" ya
            ;;
        ouch)
            link_command "$release/ouch" ouch
            mkdir -p "$data/share/zsh/site-functions" "$data/share/man/man1"
            link_if_changed "$release/completions/_ouch" "$data/share/zsh/site-functions/_ouch"
            for page in ouch ouch-compress ouch-decompress ouch-list; do
                link_if_changed "$release/man/man1/$page.1" "$data/share/man/man1/$page.1"
            done
            ;;
        *) link_command "$release/$tool" "$tool" ;;
    esac
done < "$release_manifest"

stage='配置 fd 命令'
if command -v fdfind >/dev/null; then
    link_command "$(command -v fdfind)" fd
fi
export PATH="$data/bin:$PATH"
stage='检查并安装最新版 Codex CLI（官方独立版）'
ui_progress 55
ui_section CLI "$stage"
curl --fail --silent --show-error --location --retry 2 --connect-timeout 15 \
    --output "$work/codex-install.sh" https://chatgpt.com/codex/install.sh
codex_bin="$HOME/.local/bin/codex"
PATH="$HOME/.local/bin:$PATH" CODEX_INSTALL_DIR="$HOME/.local/bin" \
    CODEX_RELEASE=latest CODEX_NON_INTERACTIVE=1 sh "$work/codex-install.sh"
standalone="${CODEX_HOME:-$HOME/.codex}/packages/standalone/current/bin/codex"
if [[ ! -x $codex_bin || ! $codex_bin -ef $standalone ]]; then
    ui_error "官方独立版安装校验失败：$codex_bin"
    exit 1
fi
"$codex_bin" --version
# Retire only the old Kael npm launcher after the standalone install succeeds.
legacy_codex=$(realpath -m "$data/lib/node_modules/@openai/codex")
if [[ -L $data/bin/codex && $(realpath -m "$data/bin/codex") == "$legacy_codex"/* ]]; then
    unlink "$data/bin/codex"
fi

build_index=0
for component in "${builds[@]}"; do
    ui_progress "$((60 + 20 * build_index / ${#builds[@]}))"
    ((++build_index))
    stage="构建 $component"
    ui_section BUILD "$stage"
    "$root/vendor/$component/build.sh" "$data/bin/$component"
    printf '%s\n' "${fingerprints[$component]}" > "$work/$component.inputs"
    mv -fT "$work/$component.inputs" "$data/bin/$component.inputs"
done
if (( desktop )); then
    stage='安装 Tabby 插件'
    ui_progress 80
    ui_section TABBY "$stage"
    if [[ ! -d $registry ]]; then
        mkdir "$work/tabby-plugins"
        cp -a "$plugins/package.json" "$plugins/package-lock.json" "$plugins/local" "$work/tabby-plugins/"
        npm ci --prefix "$work/tabby-plugins" --legacy-peer-deps --ignore-scripts --no-fund --no-audit
        mv -T -- "$work/tabby-plugins" "$registry"
    fi
    deploy_args+=(--tabby-modules "$registry/node_modules")
fi
ui_progress 85
stage='部署配置'
"$root/install.sh" "${deploy_args[@]}"
if (( desktop )); then
    ui_done "新开 $terminal 或运行 exec zsh -l 加载配置。"
else
    ui_done "运行 exec zsh -l 加载配置。"
fi
