#!/usr/bin/env bash
set -Eeuo pipefail
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
desktop=1
terminal=tabby
dry_run=0
use_apt=1
for argument in "$@"; do
    case "$argument" in
        --headless) desktop=0 ;;
        --terminal=tabby|--terminal=kitty|--terminal=both) terminal=${argument#*=} ;;
        --dry-run) dry_run=1 ;;
        --skip-apt) use_apt=0 ;;
        --with-sshub) : ;; # SSHub is now built by default; keep old commands working.
        -h|--help)
            echo '用法：./bootstrap.sh [--terminal=tabby|kitty|both] [--headless] [--dry-run] [--skip-apt]'
            exit 0
            ;;
        *) echo "未知参数：$argument" >&2; exit 2 ;;
    esac
done

machine=$(uname -m)
if [[ $(uname -s) != Linux || $machine != x86_64 && $machine != aarch64 ]]; then
    echo 'Bootstrap 支持 Ubuntu / Debian 系 Linux 的 x86_64 和 aarch64。' >&2
    exit 1
fi
if (( use_apt )) && ! command -v apt-get >/dev/null; then
    echo '未找到 apt-get。请按 README 手动安装系统依赖，再使用 --skip-apt。' >&2
    exit 1
fi

sudo_cmd=()
if (( EUID != 0 )); then
    sudo_cmd=(sudo)
fi
packages=(ca-certificates curl git zsh zsh-autosuggestions zsh-syntax-highlighting vim
          python3 python3-psutil build-essential autoconf automake bison pkg-config patch
          libevent-dev libncurses-dev zlib1g-dev libpng-dev ncurses-bin ncurses-term
          file fd-find ripgrep jq tree unzip xz-utils util-linux
          libdbus-1-dev openssh-client perl)
if (( desktop )); then
    packages+=(fontconfig fonts-liberation xclip wl-clipboard chafa)
fi
tabby_version=1.0.238
kitty_version=0.51.1
codex_version=0.171.0
rust_version=1.97.1
rust_minimum=1.90.0
release_manifest="$root/libexec/releases.tsv"
deploy_args=(--tudo-official --terminal "$terminal")
if (( !desktop )); then
    deploy_args+=(--headless)
fi
if (( dry_run )); then
    if (( use_apt )); then
        printf 'APT 依赖：%s\n' "${packages[*]}"
    fi
    awk -v machine="$machine" -v desktop="$desktop" -v terminal="$terminal" \
        '$2 == machine && ($1 != "tabby" && $1 != "kitty" ||
          desktop && (terminal == "both" || $1 == terminal)) { print $1, $4 }' "$release_manifest"
    printf '优先复用 Rust/Cargo %s+，否则自动安装 Kael 专用工具链 %s。\n' "$rust_minimum" "$rust_version"
    printf '构建定制 tmux、Gitoui 和 SSHub，安装 Codex %s。\n' "$codex_version"
    exec "$root/install.sh" --dry-run "${deploy_args[@]}"
fi

stage='安装系统依赖'
trap 'status=$?; if (( BASH_SUBSHELL == 0 )); then printf "安装失败（%s，退出码 %s）。\n" "$stage" "$status" >&2; fi; exit "$status"' ERR
if (( use_apt )); then
    if (( EUID != 0 )) && ! command -v sudo >/dev/null; then
        echo '安装系统依赖需要 sudo。也可在备齐系统依赖后使用 --skip-apt。' >&2
        exit 1
    fi
    "${sudo_cmd[@]}" apt-get update
    "${sudo_cmd[@]}" apt-get install -y "${packages[@]}"
fi
if ! command -v pkg-config >/dev/null || ! pkg-config --exists dbus-1; then
    echo '构建 SSHub 需要 pkg-config 和 libdbus-1-dev。' >&2
    exit 1
fi

stage='检查部署环境'
if ! command -v zsh >/dev/null; then
    echo '未找到 zsh，请先安装并确保它在 PATH 中。' >&2
    exit 1
fi
if (( desktop && !use_apt )) && [[ $terminal == tabby || $terminal == both ]] && ! command -v tabby >/dev/null; then
    echo '使用 --skip-apt 时请预装 Tabby，或同时指定 --headless。' >&2
    exit 1
fi

"$root/install.sh" --help >/dev/null

stage='准备安装目录'
data="${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/kael-terminal/downloads"
mkdir -p "$data/bin" "$data/opt" "$cache"
exec 9>"$data/bootstrap.lock"
flock 9
work=$(mktemp -d "$data/.bootstrap.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

download() {
    local url=$1 expected=$2 archive=$3
    if [[ -f $archive ]] &&
       printf '%s  %s\n' "$expected" "$archive" | sha256sum --check --status; then
        return
    fi
    echo "下载 ${url##*/}"
    curl --fail --silent --show-error --location --retry 2 --connect-timeout 15 \
        --output "$work/download" "$url"
    if ! printf '%s  %s\n' "$expected" "$work/download" | sha256sum --check --status; then
        echo "SHA-256 校验失败：$url" >&2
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
        echo "无法使用 Rust 和 Cargo $rust_version，请检查 $bin。" >&2
        return 1
    fi
}

stage='准备 Rust 和 Cargo'
prepare_rust

link_command() {
    local target=$1 name=$2
    ln -sfnT -- "$target" "$data/bin/$name"
}

install_binary() {
    local name=$1 destination=$2 build=$3
    local -a matches=()
    mapfile -d '' -t matches < <(find "$build" -type f -name "$name" -print0)
    if (( ${#matches[@]} != 1 )); then
        echo "压缩包中找不到唯一的可执行文件：$name" >&2
        return 1
    fi
    install -m 755 "${matches[0]}" "$destination"
}

while read -r tool architecture checksum url; do
    [[ $architecture == "$machine" ]] || continue
    stage="安装 $tool"
    if [[ $tool == tabby ]]; then
        (( desktop && use_apt )) && [[ $terminal == tabby || $terminal == both ]] || continue
        if [[ $(dpkg-query -W -f='${Version}' tabby-terminal 2>/dev/null || :) == "$tabby_version" ]] &&
           command -v tabby >/dev/null; then
            continue
        fi
    fi
    if [[ $tool == kitty ]]; then
        (( desktop )) && [[ $terminal == kitty || $terminal == both ]] || continue
        if [[ $(kitty --version 2>/dev/null || :) == "kitty $kitty_version "* ]]; then
            continue
        fi
    fi
    asset="$cache/${url##*/}"
    if [[ $tool == tabby ]]; then
        download "$url" "$checksum" "$asset"
        "${sudo_cmd[@]}" apt-get install -y "$asset"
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
            kitty)
                cp -a "$extraction"/. "$staged/"
                ;;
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
        kitty)
            link_command "$release/bin/kitty" kitty
            link_command "$release/bin/kitten" kitten
            ;;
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
            ln -sfnT -- "$release/completions/_ouch" "$data/share/zsh/site-functions/_ouch"
            for page in ouch ouch-compress ouch-decompress ouch-list; do
                ln -sfnT -- "$release/man/man1/$page.1" "$data/share/man/man1/$page.1"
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
stage='安装 Codex CLI'
if [[ $("$data/bin/codex" --version 2>/dev/null || :) != "codex-cli $codex_version" ]]; then
    npm install --global --prefix "$data" --no-audit --no-fund "@openai/codex@$codex_version"
fi

stage='构建定制 tmux'
"$root/vendor/tmux/build.sh" "$data/bin/tmux"
stage='构建 Gitoui'
"$root/vendor/gitoui/build.sh" "$data/bin/gitoui"
stage='构建 SSHub'
"$root/vendor/sshub/build.sh" "$data/bin/sshub"
if (( desktop )) && [[ $terminal == tabby || $terminal == both ]]; then
    stage='安装 Tabby 插件'
    plugins="$root/config/tabby/plugins"
    hash=$(cd "$plugins" && find package.json package-lock.json local -type f -print0 |
        sort -z | xargs -0 sha256sum | sha256sum)
    registry="$data/opt/tabby-plugins-${hash%% *}"
    if [[ ! -d $registry ]]; then
        mkdir "$work/tabby-plugins"
        cp -a "$plugins/package.json" "$plugins/package-lock.json" "$plugins/local" "$work/tabby-plugins/"
        npm ci --prefix "$work/tabby-plugins" --legacy-peer-deps --ignore-scripts --no-fund --no-audit
        mv -T -- "$work/tabby-plugins" "$registry"
    fi
    deploy_args+=(--tabby-modules "$registry/node_modules")
fi
stage='部署配置'
"$root/install.sh" "${deploy_args[@]}"
if (( desktop )); then
    printf '\n安装完成。新开 %s 或运行 exec zsh -l 加载配置。\n' "$terminal"
else
    printf '\n安装完成。运行 exec zsh -l 加载配置。\n'
fi
