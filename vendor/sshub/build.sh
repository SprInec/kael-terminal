#!/bin/sh
set -eu

src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
data=${XDG_DATA_HOME:-"$HOME/.local/share"}
destination=${1:-"$data/kael-terminal/bin/sshub"}
version=0.22.3
expected=66ded22dd7259b53455fce8a897cf7f687112475c3d0650ac77e97596c72ca69
url="https://codeload.github.com/Petyok/SSHub/tar.gz/refs/tags/v$version"

if ! command -v cargo >/dev/null; then
    echo '构建 SSHub 需要 Rust 和 Cargo。' >&2
    exit 1
fi
if ! command -v pkg-config >/dev/null || ! pkg-config --exists dbus-1; then
    echo '构建 SSHub 需要 pkg-config 和 libdbus-1-dev。' >&2
    exit 1
fi
if ! command -v patch >/dev/null; then
    echo '构建 SSHub 需要 patch。' >&2
    exit 1
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/kael-sshub.XXXXXX")
staged=
trap 'rm -rf -- "$work"; if [ -n "$staged" ]; then rm -f -- "$staged"; fi' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

archive=${2:-"$work/sshub.tar.gz"}
if [ "$#" -lt 2 ]; then
    curl --fail --silent --show-error --location --retry 2 --connect-timeout 15 \
        --output "$archive" "$url"
fi
if ! printf '%s  %s\n' "$expected" "$archive" | sha256sum --check --status; then
    echo "SHA-256 校验失败：$archive" >&2
    exit 1
fi

mkdir "$work/source"
tar -xzf "$archive" --strip-components=1 -C "$work/source"
patch --directory "$work/source" --strip=1 --batch --forward --fuzz=0 \
    --input "$src/kael-ui.patch"
cargo build --manifest-path "$work/source/Cargo.toml" --target-dir "$work/target" \
    --release --locked --bin sshub
"$work/target/release/sshub" --version

directory=$(dirname -- "$destination")
mkdir -p "$directory"
staged=$(mktemp "$directory/.sshub.XXXXXX")
install -m 755 "$work/target/release/sshub" "$staged"
mv -fT -- "$staged" "$destination"
staged=
