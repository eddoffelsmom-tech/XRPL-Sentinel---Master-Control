#!/usr/bin/env bash
# Wrapper for scripts/restore.mjs. Usage: scripts/restore.sh <backup-dir> [options]
set -euo pipefail
command -v node >/dev/null || { echo "node not found on PATH" >&2; exit 127; }
# Resolve the backup dir against the caller's cwd before we move to the project root.
if [ $# -ge 1 ] && [[ "$1" != --* ]]; then
  first="$(cd -- "$(dirname -- "$1")" && pwd)/$(basename -- "$1")"
  shift
  set -- "$first" "$@"
fi
cd "$(dirname "$0")/.."
exec node scripts/restore.mjs "$@"
