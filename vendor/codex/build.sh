#!/bin/sh
set -eu

src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
data="${XDG_DATA_HOME:-$HOME/.local/share}/kael-terminal"
version=0.172.0
rust_version=1.99.1
v8_version=152.2.0
source_checksum=8a4a4bd174f87394ed7a63c8fe1bf8207d9d691468e465fe56e418018ecc5549
patch="$src/responsive-sixel-sidebar.patch"
patch_checksum=$(sha256sum "$patch")
release="$data/opt/codex-preview-$version-${patch_checksum%% *}"

mkdir -p "$data/opt"
exec 9>"$data/codex-preview.lock"
flock 9
work=$(mktemp -d "$data/.codex-preview.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

download() {
    curl --fail --silent --show-error --location --retry 2 --connect-timeout 15 \
        --output "$2" "$1"
}

if [ ! -d "$release" ]; then
    target=$(rustc "+$rust_version" --print host-tuple)
    case "$target" in
        x86_64-unknown-linux-gnu|aarch64-unknown-linux-gnu) ;;
        *) echo "Codex 预览构建暂不支持 $target。" >&2; exit 1 ;;
    esac
    archive=${1:-"$work/codex.tar.gz"}
    if [ "$#" -eq 0 ]; then
        download "https://codeload.github.com/openai/codex/tar.gz/refs/tags/rust-v$version" "$archive"
    fi
    if ! printf '%s  %s\n' "$source_checksum" "$archive" | sha256sum --check --status; then
        echo "Codex 源码 SHA-256 校验失败：$archive" >&2
        exit 1
    fi
    mkdir "$work/source" "$work/release" "$work/v8"
    tar -xzf "$archive" --strip-components=1 -C "$work/source"
    patch --directory "$work/source" --strip=1 --batch --forward --fuzz=0 --input "$patch"

    # Use the same checked V8 artifacts as upstream's Cargo release build.
    profile="ptrcomp_sandbox_release_$target"
    v8_url="https://github.com/openai/codex/releases/download/rusty-v8-v$v8_version"
    v8_manifest="rusty_v8_$profile.sha256"
    v8_archive="librusty_v8_$profile.a.gz"
    v8_binding="src_binding_$profile.rs"
    v8_pin="$work/source/third_party/v8/rusty_v8_$(printf '%s' "$v8_version" | tr . _)_release_manifests.sha256"
    (
        cd "$work/v8"
        download "$v8_url/$v8_manifest" "$v8_manifest"
        awk -v manifest="$v8_manifest" '$2 == manifest { print }' "$v8_pin" | sha256sum --check --strict
        download "$v8_url/$v8_archive" "$v8_archive"
        download "$v8_url/$v8_binding" "$v8_binding"
        sha256sum --check --strict "$v8_manifest"
    )

    (
        cd "$work/source/codex-rs"
        export CARGO_TARGET_DIR="$work/target"
        export CARGO_NET_GIT_FETCH_WITH_CLI=true
        export CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_DEBUG=0
        # The release tag updates the workspace version ahead of Cargo.lock.
        cargo "+$rust_version" update --workspace
        cargo "+$rust_version" build --locked --release --target "$target" --bin bwrap
        output="$CARGO_TARGET_DIR/$target/release"
        strip --strip-debug --strip-unneeded "$output/bwrap"
        digest=$(sha256sum "$output/bwrap")
        export CODEX_BWRAP_SHA256="${digest%% *}"
        export RUSTY_V8_ARCHIVE="$work/v8/$v8_archive" RUSTY_V8_SRC_BINDING_PATH="$work/v8/$v8_binding"
        cargo "+$rust_version" build --locked --release --target "$target" --bin codex
        strip --strip-debug --strip-unneeded "$output/codex"
        install -m 755 "$output/codex" "$output/bwrap" "$work/release"
        "$work/release/codex" --version
    )
    mv -T -- "$work/release" "$release"
fi

ln -s -- "$release" "$work/preview"
mv -Tf -- "$work/preview" "$data/codex-preview"
