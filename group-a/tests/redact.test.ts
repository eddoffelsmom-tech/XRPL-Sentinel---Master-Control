import { describe, expect, it } from "vitest";
import { Wallet } from "xrpl";
import { redactDeep, redactString } from "@/lib/sentinel/redact";

describe("redact", () => {
  it("redacts sensitive keys at any depth", () => {
    const out = redactDeep({ a: { seed: "x", privateKey: "y", apiKey: "z", ok: "fine", list: [{ token: "t" }] } });
    expect(JSON.stringify(out)).not.toMatch(/"x"|"y"|"z"|"t"/);
    expect(out.a.ok).toBe("fine");
  });

  it("scrubs real family seeds and 64-hex keys out of free text", () => {
    const w = Wallet.generate();
    const msg = `failed with seed ${w.seed} and key ${"AB".repeat(32)}`;
    const out = redactString(msg);
    expect(out).not.toContain(w.seed as string);
    expect(out).not.toContain("AB".repeat(32));
  });

  it("does not mangle ordinary text or classic addresses", () => {
    const s = "swap buy 10 XRP via rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De sequentially";
    expect(redactString(s)).toBe(s);
  });

  it("turns Errors into redacted messages", () => {
    const w = Wallet.generate();
    expect(JSON.stringify(redactDeep({ e: new Error(`bad ${w.seed}`) }))).not.toContain(w.seed as string);
  });
});
