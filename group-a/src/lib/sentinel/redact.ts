/**
 * Redaction layer. Everything that is logged, audited, mirrored to disk or sent to the UI passes
 * through here so key material cannot leak by accident. Pure / I-O free.
 */
const SENSITIVE_KEY = /seed|secret|private|mnemonic|passphrase|password|api[_-]?key|token|signature|tx_blob|authorization/i;
// XRPL family seeds: 's' + 20-30 base58 chars (secp256k1 ~29 chars, "sEd..." ed25519 ~29 chars).
const FAMILY_SEED = /\bs[1-9A-HJ-NP-Za-km-z]{24,30}\b/g;
const HEX_KEY = /\b(?:ED)?[0-9A-F]{64}\b/g;

export const REDACTED = "[REDACTED]";

export function redactString(s: string): string {
  return s.replace(FAMILY_SEED, REDACTED).replace(HEX_KEY, REDACTED);
}

export function redactDeep<T>(value: T, depth = 0): T {
  if (depth > 12) return REDACTED as unknown as T;
  if (typeof value === "string") return redactString(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1)) as unknown as T;
  if (value && typeof value === "object") {
    if (value instanceof Error) return redactString(value.message) as unknown as T;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? REDACTED : redactDeep(v, depth + 1);
    }
    return out as T;
  }
  return value;
}
