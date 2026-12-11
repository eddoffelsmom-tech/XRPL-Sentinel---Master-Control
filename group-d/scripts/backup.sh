#!/usr/bin/env bash
# Wrapper for scripts/backup.mjs (cron-friendly). Usage: scripts/backup.sh [backup.mjs options]
set -euo pipefail
cd "$(dirname "$0")/.."
command -v node >/dev/null || { echo "node not found on PATH" >&2; exit 127; }
exec node scripts/backup.mjs "$@"
