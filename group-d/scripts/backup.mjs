#!/usr/bin/env node
// XRPL Sentinel backup: pg_dump + plugin/log dirs + encrypted secrets blob, with a checksum manifest.
// Usage: node scripts/backup.mjs [--out DIR] [--keep N] [--include PATH]... [--no-logs] [--label TEXT]
import { createBackup, loadDotEnv, parseArgs } from "./lib/common.mjs";

const HELP = `Usage: node scripts/backup.mjs [options]
  --out DIR        backup root (default: $SENTINEL_BACKUP_DIR or ./backups)
  --keep N         keep the newest N backups (default 14, 0 = keep all)
  --include PATH   extra file/dir to copy (repeatable)
  --no-logs        skip the log directory
  --label TEXT     suffix for the backup folder name
Requires pg_dump/pg_restore on PATH (or PG_BIN_DIR). DB comes from DATABASE_URL / .env.
The secrets .keyfile is never included.`;

try {
  const a = parseArgs(process.argv.slice(2), { bool: ["no-logs", "help"], multi: ["include"] });
  if (a.help) {
    console.log(HELP);
    process.exit(0);
  }
  loadDotEnv();
  await createBackup({
    out: a.out,
    keep: a.keep === undefined ? 14 : Number(a.keep),
    extra: a.include ?? [],
    logs: !a["no-logs"],
    label: a.label ?? "",
  });
} catch (e) {
  console.error(`✗ backup failed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
