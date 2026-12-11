import path from "node:path";

/**
 * Runtime locations. `scripts/lib/common.mjs` mirrors these defaults — keep
 * both in sync (env vars are the contract).
 */
export function dataDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.SENTINEL_DATA_DIR || "data");
}
export function logDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.SENTINEL_LOG_DIR || path.join(/*turbopackIgnore: true*/ dataDir(), "logs"));
}
export function logFile(): string {
  return path.join(logDir(), "sentinel.log");
}
export function secretsDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.SENTINEL_SECRETS_DIR || path.join(/*turbopackIgnore: true*/ dataDir(), "secrets"));
}
export function backupDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.SENTINEL_BACKUP_DIR || "backups");
}
export function pluginDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.SENTINEL_PLUGIN_DIR || "plugins");
}
/** File written by scripts/backup.mjs and read by the watchdog. */
export const LAST_BACKUP_FILE = ".last-backup.json";
export function lastBackupFile(): string {
  return path.join(backupDir(), LAST_BACKUP_FILE);
}
