import { redactDeep } from "./redact";

type Level = "debug" | "info" | "warn" | "error";

/** Structured, redacting logger. `console.*` is forbidden inside lib/sentinel (see invariants test). */
export function logger(scope: string) {
  const write = (level: Level, msg: string, extra?: unknown) => {
    if (process.env.VITEST && !process.env.SENTINEL_LOG_IN_TESTS) return;
    const line = JSON.stringify(
      redactDeep({ t: new Date().toISOString(), level, scope, msg, ...(extra !== undefined ? { extra } : {}) }),
    );
    (level === "error" || level === "warn" ? process.stderr : process.stdout).write(line + "\n");
  };
  return {
    debug: (m: string, e?: unknown) => write("debug", m, e),
    info: (m: string, e?: unknown) => write("info", m, e),
    warn: (m: string, e?: unknown) => write("warn", m, e),
    error: (m: string, e?: unknown) => write("error", m, e),
  };
}
