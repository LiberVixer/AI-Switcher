#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")/../.."
build_sysroot="$HOME/.cache/codex-switcher-build/sysroot"
if [[ -x "$build_sysroot/usr/bin/cargo" ]]; then
    export PATH="$build_sysroot/usr/bin:$PATH"
    build_lib="$build_sysroot/usr/lib/x86_64-linux-gnu"
    export LD_LIBRARY_PATH="$build_lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    export LIBRARY_PATH="$build_lib${LIBRARY_PATH:+:$LIBRARY_PATH}"
    export PKG_CONFIG_PATH="$build_lib/pkgconfig:$build_sysroot/usr/share/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
    export PKG_CONFIG_SYSROOT_DIR="$build_sysroot"
fi

pnpm install --frozen-lockfile
pnpm build
cargo build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol \
    --bin codex-switcher -j "${CODEX_SWITCHER_BUILD_JOBS:-4}"
