// Pure XRPL helpers. No network, no keys.

export type Network = "mainnet" | "testnet" | "devnet";

export const dropsToXrp = (d: string | number): number => Number(d) / 1e6;

const isHex40 = (c: string) => c.length === 40 && /^[0-9A-Fa-f]{40}$/.test(c);

/** AMM LP-token currency codes are 160-bit codes starting with 0x03. */
export const isLpCurrency = (c: string): boolean => isHex40(c) && c.toUpperCase().startsWith("03");

export function decodeCurrency(code: string): string {
  if (isHex40(code)) {
    const txt = Buffer.from(code, "hex").toString("ascii").replace(/\0+$/, "");
    if (txt.length > 0 && /^[\x20-\x7E]+$/.test(txt)) return txt;
    return code.slice(0, 8).toUpperCase();
  }
  return code;
}

export function encodeCurrency(symbol: string): string {
  if (symbol.length === 3 || isHex40(symbol)) return symbol;
  return Buffer.from(symbol, "ascii").toString("hex").toUpperCase().padEnd(40, "0");
}

export const isClassicAddress = (a: string): boolean => /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(a);
