// Pure redaction layer. Everything that leaves the process (logs, alerts) goes through this.

const SECRET_KEY = /(seed|secret|private.?key|mnemonic|passphrase|password|^pin$|token|authorization|cookie|api.?key|signature)/i;

const PATTERNS: [RegExp, string][] = [
  [/\bs[1-9A-HJ-NP-Za-km-z]{25,34}\b/g, "[REDACTED_SEED]"],
  [/\b[0-9A-Fa-f]{64}\b/g, "[REDACTED_HEX64]"],
  [/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]"],
  [/([?&](?:token|pin|key|secret)=)[^&\s]+/gi, "$1[REDACTED]"],
];

export function redactString(input: string): string {
  let out = input;
  const envToken = process.env.SENTINEL_TOKEN;
  if (envToken && envToken.length >= 8) out = out.split(envToken).join("[REDACTED_TOKEN]");
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export function redact(value: unknown, depth = 0): unknown {
  if (value == null) return value;
  if (typeof value === "string") return redactString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth > 6) return "[DEPTH]";
  if (value instanceof Error) return { name: value.name, message: redactString(value.message) };
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? "[REDACTED]" : redact(v, depth + 1);
    }
    return out;
  }
  return String(value);
}
