import fs from "node:fs";
import { logDir, logFile } from "./paths";
import { safeStringify, redactText } from "./redact";

/**
 * The only sanctioned output path inside lib/sentinel (no console.*).
 * Everything is redacted before it reaches a sink.
 */

export type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type LogSink = (line: string, level: Level) => void;

export interface LogStats {
  linesWritten: number;
  fileErrors: number;
  lastFileError: string | null;
  lastFileWriteAt: number | null;
}

const MAX_BYTES = 10 * 1024 * 1024;
const KEEP_ROTATED = 3;

const g = globalThis as typeof globalThis & {
  __sentinelLog?: { sink: LogSink | null; stats: LogStats; size: number | null; file: string | null };
};
const state = (g.__sentinelLog ??= {
  sink: null,
  stats: { linesWritten: 0, fileErrors: 0, lastFileError: null, lastFileWriteAt: null },
  size: null,
  file: null,
});

/** Tests replace the sink to capture output (disables file + stdio output). */
export function setLogSink(sink: LogSink | null): void {
  state.sink = sink;
}

export function getLogStats(): LogStats {
  return { ...state.stats };
}

function minLevel(): number {
  const l = (process.env.SENTINEL_LOG_LEVEL || "info").toLowerCase() as Level;
  return ORDER[l] ?? ORDER.info;
}

function rotateIfNeeded(file: string, incoming: number): void {
  if (state.size === null || state.file !== file) {
    try {
      state.size = fs.statSync(file).size;
    } catch {
      state.size = 0;
    }
    state.file = file;
  }
  if (state.size + incoming <= MAX_BYTES) return;
  for (let i = KEEP_ROTATED; i >= 1; i--) {
    const from = i === 1 ? file : `${file}.${i - 1}`;
    try {
      if (i === KEEP_ROTATED) fs.rmSync(`${file}.${i}`, { force: true });
      if (fs.existsSync(from)) fs.renameSync(from, `${file}.${i}`);
    } catch {
      /* best effort */
    }
  }
  state.size = 0;
}

function writeFile(line: string): void {
  const file = logFile();
  try {
    fs.mkdirSync(logDir(), { recursive: true, mode: 0o700 });
    const data = line + "\n";
    rotateIfNeeded(file, Buffer.byteLength(data));
    fs.appendFileSync(file, data, { mode: 0o600 });
    state.size = (state.size ?? 0) + Buffer.byteLength(data);
    state.stats.lastFileWriteAt = Date.now();
  } catch (e) {
    state.stats.fileErrors += 1;
    state.stats.lastFileError = redactText(e instanceof Error ? e.message : String(e));
  }
}

function emit(scope: string, level: Level, msg: string, extra?: unknown): void {
  if (ORDER[level] < minLevel()) return;
  const parts = [new Date().toISOString(), level.toUpperCase().padEnd(5), scope, safeStringify(msg)];
  if (extra !== undefined) parts.push(safeStringify(extra));
  const line = parts.join(" ");
  state.stats.linesWritten += 1;
  if (state.sink) {
    state.sink(line, level);
    return;
  }
  writeFile(line);
  (level === "error" || level === "warn" ? process.stderr : process.stdout).write(line + "\n");
}

export interface Logger {
  debug(msg: string, extra?: unknown): void;
  info(msg: string, extra?: unknown): void;
  warn(msg: string, extra?: unknown): void;
  error(msg: string, extra?: unknown): void;
}

export function logger(scope: string): Logger {
  return {
    debug: (m, x) => emit(scope, "debug", m, x),
    info: (m, x) => emit(scope, "info", m, x),
    warn: (m, x) => emit(scope, "warn", m, x),
    error: (m, x) => emit(scope, "error", m, x),
  };
}
