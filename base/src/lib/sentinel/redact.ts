/**
 * Secret redaction. Every log line, alert body, push notification and audit
 * record passes through here before leaving process memory.
 *
 * Two layers:
 *  1. key-based  — object keys that look secret-ish are replaced wholesale
 *  2. value-based — XRPL family seeds, long hex private keys, bearer tokens,
 *     `token=`/`secret=` style pairs and mnemonics-by-label inside free text
 */

export const REDACTED = "[REDACTED]";

const SECRET_KEY = /(secret|seed|private|passw|mnemonic|family|token|pin$|api[-_]?key|authorization|cookie)/i;

// XRPL family seed: base58, starts with 's', typically 25-31 chars (sEd… for ed25519, sn… secp).
const FAMILY_SEED = /\bs[1-9A-HJ-NP-Za-km-z]{24,33}\b/g;
// 66-hex private keys with XRPL prefixes (ED… / 00…).
const HEX_PRIVATE_66 = /\b(?:ED|00)[0-9A-Fa-f]{64}\b/g;
// 64-hex only when labelled (tx hashes are 64-hex and must stay readable).
const LABELLED_HEX = /((?:secret|seed|private[_ -]?key|priv)\w*["']?\s*[:=]\s*["']?)[0-9A-Fa-f]{32,}/gi;
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const KV_SECRET = /\b((?:token|secret|password|passwd|pin|api[_-]?key|seed)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&,;]+)/gi;
const URL_TOKEN = /([?&](?:token|key|secret|pin)=)[^&\s]+/gi;
const NTFY_URL = /(ntfy\.sh\/)[A-Za-z0-9_-]+/gi;

export function redactText(input: string): string {
  return input
    .replace(BEARER, `$1${REDACTED}`)
    .replace(URL_TOKEN, `$1${REDACTED}`)
    .replace(NTFY_URL, `$1${REDACTED}`)
    .replace(LABELLED_HEX, `$1${REDACTED}`)
    .replace(KV_SECRET, `$1${REDACTED}`)
    .replace(HEX_PRIVATE_66, REDACTED)
    .replace(FAMILY_SEED, REDACTED);
}

export function redactDeep<T>(value: T, depth = 0): T {
  if (depth > 8) return REDACTED as unknown as T;
  if (typeof value === "string") return redactText(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1)) as unknown as T;
  if (value instanceof Error) return redactText(value.message) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? REDACTED : redactDeep(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

/** Safe stringify for logs/audit: redacts, never throws. */
export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(redactDeep(value));
  } catch {
    return '"[unserializable]"';
  }
}
