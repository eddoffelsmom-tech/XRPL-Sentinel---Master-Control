/** Pure redaction layer. Anything that might carry a secret goes through here before logs/alerts. */

const PATTERNS: Array<[RegExp, string]> = [
  // XRPL family seeds (s + base58, 25-31 chars) and hex secrets/private keys
  [/\bs[1-9A-HJ-NP-Za-km-z]{24,30}\b/g, "[REDACTED_SEED]"],
  [/\b(?:ED)?[0-9A-F]{64}\b/g, "[REDACTED_HEX]"],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]"],
  [/([?&](?:token|pin|key|secret|password)=)[^&\s]+/gi, "$1[REDACTED]"],
  [/("?(?:secret|seed|private_?key|password|token|pin|api_?key)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi, "$1[REDACTED]"],
  [/(ntfy\.sh\/)[^\s/]+/gi, "$1[REDACTED_TOPIC]"],
];

export function redact(input: string): string {
  let out = input;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export function redactValue(v: unknown): string {
  if (typeof v === "string") return redact(v);
  if (v instanceof Error) return redact(`${v.name}: ${v.message}`);
  try {
    return redact(JSON.stringify(v));
  } catch {
    return "[unserializable]";
  }
}
