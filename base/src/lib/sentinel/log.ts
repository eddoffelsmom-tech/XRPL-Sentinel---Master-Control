import { redactText, safeJson } from "./redact";

type Level = "debug" | "info" | "warn" | "error";

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN = ORDER[(process.env.SENTINEL_LOG_LEVEL as Level) ?? "info"] ?? 20;

function emit(level: Level, scope: string, msg: string, extra?: unknown) {
  if (ORDER[level] < MIN) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${redactText(msg)}${
    extra === undefined ? "" : " " + safeJson(extra)
  }`;
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line);
}

/** Redacting logger. Never use console.* directly inside lib/sentinel. */
export function logger(scope: string) {
  return {
    debug: (m: string, x?: unknown) => emit("debug", scope, m, x),
    info: (m: string, x?: unknown) => emit("info", scope, m, x),
    warn: (m: string, x?: unknown) => emit("warn", scope, m, x),
    error: (m: string, x?: unknown) => emit("error", scope, m, x),
  };
}
