import { redact, redactString } from "./redact";

type Level = "debug" | "info" | "warn" | "error";

/** The only sanctioned log sink inside lib/sentinel (no console.*). Always redacts. */
export function logger(name: string) {
  const write = (level: Level, msg: string, extra?: unknown) => {
    if (level === "debug" && process.env.SENTINEL_DEBUG !== "1") return;
    const line = JSON.stringify({
      t: new Date().toISOString(),
      level,
      name,
      msg: redactString(msg),
      ...(extra !== undefined ? { extra: redact(extra) } : {}),
    });
    (level === "warn" || level === "error" ? process.stderr : process.stdout).write(line + "\n");
  };
  return {
    debug: (m: string, e?: unknown) => write("debug", m, e),
    info: (m: string, e?: unknown) => write("info", m, e),
    warn: (m: string, e?: unknown) => write("warn", m, e),
    error: (m: string, e?: unknown) => write("error", m, e),
  };
}
