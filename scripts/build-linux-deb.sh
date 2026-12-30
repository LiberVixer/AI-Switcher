#!/usr/bin/env bash
set -euo pipefail

project_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$project_root"

# Rust can embed absolute filenames in panic and logging metadata even after
# stripping debug symbols. Cover Cargo dependencies and the entire build tree.
cargo_root=${CARGO_HOME:-"$HOME/.cargo"}
encoded_flags=${CARGO_ENCODED_RUSTFLAGS:-}
if [[ -z "$encoded_flags" && -n "${RUSTFLAGS:-}" ]]; then
    read -r -a flags <<< "$RUSTFLAGS"
    printf -v encoded_flags '%s\x1f' "${flags[@]}"
    encoded_flags=${encoded_flags%$'\x1f'}
fi
export CARGO_ENCODED_RUSTFLAGS="${encoded_flags:+$encoded_flags$'\x1f'}--remap-path-prefix=$HOME=/build/user"$'\x1f'"--remap-path-prefix=$cargo_root=/build/cargo"$'\x1f'"--remap-path-prefix=$project_root=/build/ai-switcher"

if [[ -n "${PKG_CONFIG_SYSROOT_DIR:-}" && "$PKG_CONFIG_SYSROOT_DIR" != / ]]; then
    export AI_SWITCHER_PKG_CONFIG=${PKG_CONFIG:-$(command -v pkg-config)}
    export PKG_CONFIG="$project_root/scripts/release-pkg-config.sh"
fi

pnpm exec tauri build --bundles deb "$@" -- --locked
version=$(node -p "require('./package.json').version")
python3 scripts/check-linux-deb.py "src-tauri/target/release/bundle/deb/AI Switcher_${version}_amd64.deb"
