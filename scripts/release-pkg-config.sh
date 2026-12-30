#!/usr/bin/env bash
set -euo pipefail

# x11-dl embeds pkg-config's library directory for runtime loading. A custom
# compile-time sysroot is useful for linking, but must not be a runtime path.
if [[ "${CARGO_PKG_NAME:-}" == x11-dl && " $* " == *" --variable=libdir "* ]]; then
    library_dir=$("$AI_SWITCHER_PKG_CONFIG" "$@")
    printf '%s\n' "${library_dir#"$PKG_CONFIG_SYSROOT_DIR"}"
else
    exec "$AI_SWITCHER_PKG_CONFIG" "$@"
fi
