import { redactValue } from "./redact";

export interface Logger {
  info(msg: string, ...rest: unknown[]): void;
  warn(msg: string, ...rest: unknown[]): void;
  error(msg: string, ...rest: unknown[]): void;
}

/** The only sanctioned way to log inside lib/sentinel. Output is always redacted. */
export function logger(scope: string): Logger {
  const emit = (level: "info" | "warn" | "error", msg: string, rest: unknown[]) => {
    const line = [msg, ...rest].map(redactValue).join(" ");
    const out = `[sentinel:${scope}] ${line}`;
    if (level === "error") process.stderr.write(out + "\n");
    else process.stdout.write(out + "\n");
  };
  return {
    info: (m, ...r) => emit("info", m, r),
    warn: (m, ...r) => emit("warn", m, r),
    error: (m, ...r) => emit("error", m, r),
  };
}
