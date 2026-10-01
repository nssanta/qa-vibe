#!/usr/bin/env bash
# Compatibility entry point for a lightweight tracked-text publication guard.
# Findings contain only rule IDs, relative filenames and line numbers.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
exec node scripts/lib/publication-guard.mjs
