import fs from "node:fs";
import { logDir, logFile } from "./paths";
import { redactText, safeJson } from "./redact";

export type Level = "debug" | "info" | "warn" | "error";

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_BYTES = 10 * 1024 * 1024;
const KEEP_ROTATED = 3;

export interface LogStats {
  linesWritten: number;
  fileErrors: number;
  lastFileError: string | null;
  lastFileWriteAt: number | null;
}

type LogState = { stats: LogStats; size: number | null; file: string | null };
const g = globalThis as typeof globalThis & { __sentinelLog?: LogState };
const state = (g.__sentinelLog ??= {
  stats: { linesWritten: 0, fileErrors: 0, lastFileError: null, lastFileWriteAt: null },
  size: null,
  file: null,
});

function minimumLevel(): number {
  const level = (process.env.SENTINEL_LOG_LEVEL || "info").toLowerCase() as Level;
  return ORDER[level] ?? ORDER.info;
}

function rotateIfNeeded(file: string, incomingBytes: number): void {
  if (state.size === null || state.file !== file) {
    try {
      state.size = fs.statSync(file).size;
    } catch {
      state.size = 0;
    }
    state.file = file;
  }
  if (state.size + incomingBytes <= MAX_BYTES) return;
  for (let i = KEEP_ROTATED; i >= 1; i--) {
    const from = i === 1 ? file : `${file}.${i - 1}`;
    try {
      if (i === KEEP_ROTATED) fs.rmSync(`${file}.${i}`, { force: true });
      if (fs.existsSync(from)) fs.renameSync(from, `${file}.${i}`);
    } catch {
      // Rotation is best effort; append still reports write failures.
    }
  }
  state.size = 0;
}

function writeFile(line: string): void {
  const file = logFile();
  try {
    fs.mkdirSync(logDir(), { recursive: true, mode: 0o700 });
    const data = `${line}\n`;
    rotateIfNeeded(file, Buffer.byteLength(data));
    fs.appendFileSync(file, data, { mode: 0o600 });
    state.size = (state.size ?? 0) + Buffer.byteLength(data);
    state.stats.lastFileWriteAt = Date.now();
  } catch (error) {
    state.stats.fileErrors++;
    state.stats.lastFileError = redactText(error instanceof Error ? error.message : String(error));
  }
}

export function getLogStats(): LogStats {
  return { ...state.stats };
}

function emit(level: Level, scope: string, msg: string, extra?: unknown): void {
  if (ORDER[level] < minimumLevel()) return;
  const line = [
    new Date().toISOString(),
    level.toUpperCase().padEnd(5),
    redactText(scope),
    safeJson(msg),
    ...(extra === undefined ? [] : [safeJson(extra)]),
  ].join(" ");
  state.stats.linesWritten++;
  writeFile(line);
  (level === "error" || level === "warn" ? process.stderr : process.stdout).write(`${line}\n`);
}

/** The sole output path for sentinel code; redact before writing to disk or streams. */
export function logger(scope: string) {
  return {
    debug: (m: string, x?: unknown) => emit("debug", scope, m, x),
    info: (m: string, x?: unknown) => emit("info", scope, m, x),
    warn: (m: string, x?: unknown) => emit("warn", scope, m, x),
    error: (m: string, x?: unknown) => emit("error", scope, m, x),
  };
}
