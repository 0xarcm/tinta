#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
mkdir -p "$ROOT_DIR/build"

CFLAGS=(-O2 -Wall -Wextra -Werror -std=c11 -D_POSIX_C_SOURCE=200809L)
if [[ "${TINTA_STATIC:-0}" == "1" ]]; then
  CFLAGS+=(-static)
fi

gcc "${CFLAGS[@]}" -o "$ROOT_DIR/build/tinta-helper" "$ROOT_DIR/native/tinta-helper.c"
strip "$ROOT_DIR/build/tinta-helper" 2>/dev/null || true
chmod +x "$ROOT_DIR/build/tinta-helper"
echo "Built $ROOT_DIR/build/tinta-helper ($(du -h "$ROOT_DIR/build/tinta-helper" | cut -f1))"
