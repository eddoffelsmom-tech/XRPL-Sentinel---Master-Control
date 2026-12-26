import path from "node:path";

export function dataDir(): string {
  return path.resolve(process.env.SENTINEL_DATA_DIR || "data");
}

export function logDir(): string {
  return path.resolve(process.env.SENTINEL_LOG_DIR || path.join(dataDir(), "logs"));
}

export function logFile(): string {
  return path.join(logDir(), "sentinel.log");
}

export function secretsDir(): string {
  return path.resolve(process.env.SENTINEL_SECRETS_DIR || path.join(dataDir(), "secrets"));
}

export function backupDir(): string {
  return path.resolve(process.env.SENTINEL_BACKUP_DIR || "backups");
}

export const LAST_BACKUP_FILE = ".last-backup.json";

export function lastBackupFile(): string {
  return path.join(backupDir(), LAST_BACKUP_FILE);
}
