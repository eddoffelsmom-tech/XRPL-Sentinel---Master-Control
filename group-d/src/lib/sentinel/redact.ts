/**
 * Redaction layer. Pure, I/O-free. Every string that leaves the process
 * through the logger, an alert body or an API error goes through here.
 */

export const REDACTED = "[REDACTED]";

const SENSITIVE_KEY =
  /(secret|password|passwd|pwd|pin|token|seed|mnemonic|private[_-]?key|api[_-]?key|authorization|cookie|passphrase|master[_-]?key)/i;

const RULES: Array<[RegExp, string | ((m: string, ...g: string[]) => string)]> = [
  // XRPL family seed (s...) 25-31 base58 chars; also covers secp/ed seeds "sEd..."
  [/\bs[1-9A-HJ-NP-Za-km-z]{24,30}\b/g, REDACTED],
  // 64-hex private keys / 66-hex ed25519 keys with 00/ED prefix. Tx hashes are
  // also 64 hex — see `keepTxHashes` option for where hashes are public data.
  [/\b(?:ED)?[0-9A-Fa-f]{64}\b/g, REDACTED],
  // postgres://user:pass@host
  [/\b([a-z][a-z0-9+.-]*:\/\/[^:\/\s@]+:)([^@\s]+)(@)/gi, (_m, a, _b, c) => `${a}${REDACTED}${c}`],
  // Authorization: Bearer xxx
  [/\b(Bearer\s+)[A-Za-z0-9._~+\/=-]{6,}/gi, (_m, a) => `${a}${REDACTED}`],
  // ?token=xxx / &pin=xxx / token: xxx / password=xxx
  [
    /\b((?:token|pin|pw|pwd|password|passwd|secret|seed|api[_-]?key|passphrase|master[_-]?key|private[_-]?key)["']?\s*[=:]\s*["']?)([^\s"'&,;}]+)/gi,
    (_m, a) => `${a}${REDACTED}`,
  ],
  // Session cookie values
  [/\b(sentinel_session=)[^;\s]+/gi, (_m, a) => `${a}${REDACTED}`],
  // AES-GCM blobs produced by our secret store
  [/\bsentinel-enc:v\d+:[A-Za-z0-9+\/=:_-]+/g, REDACTED],
];

export interface RedactOptions {
  /** Tx hashes are 64 hex but public; keep them when the caller knows it. */
  keepTxHashes?: boolean;
}

export function redactText(input: string, opts: RedactOptions = {}): string {
  let out = input;
  for (const [re, rep] of RULES) {
    if (opts.keepTxHashes && rep === REDACTED && re.source.includes("[0-9A-Fa-f]{64}")) continue;
    out = out.replace(re, rep as string);
  }
  return out;
}

export function redactDeep(value: unknown, opts: RedactOptions = {}, depth = 0): unknown {
  if (depth > 8) return "[depth-limit]";
  if (typeof value === "string") return redactText(value, opts);
  if (value instanceof Error) {
    return { name: value.name, message: redactText(value.message, opts), stack: redactText(value.stack ?? "", opts) };
  }
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, opts, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) && v != null && v !== "" ? REDACTED : redactDeep(v, opts, depth + 1);
    }
    return out;
  }
  return value;
}

/** Safe single-line representation for log output. */
export function safeStringify(value: unknown): string {
  if (typeof value === "string") return redactText(value);
  try {
    return redactText(JSON.stringify(redactDeep(value)));
  } catch {
    return "[unserializable]";
  }
}
