import { describe, expect, it } from "vitest";
import { REDACTED, redactDeep, redactText, safeJson } from "../src/lib/sentinel/redact";

const SEED = "snoPBrXtMeMyMHUVTgbuqAfg1SUTb"; // public XRPL docs example seed (not a real wallet)
const TXHASH = "A79F2EFC3D0B852D836F53740998B70A9F6965B69E38BB66ABCCD9F2170FF4BF";
const EDKEY = "ED" + "9F".repeat(32);

describe("redaction", () => {
  it("removes family seeds from free text", () => {
    const out = redactText(`wallet loaded with ${SEED} ok`);
    expect(out).not.toContain(SEED);
    expect(out).toContain(REDACTED);
  });
  it("removes 66-hex private keys", () => expect(redactText(`k=${EDKEY}`)).not.toContain(EDKEY));
  it("keeps 64-hex tx hashes readable", () => expect(redactText(`tx ${TXHASH}`)).toContain(TXHASH));
  it("redacts labelled hex secrets", () => expect(redactText(`private_key: ${"ab".repeat(32)}`)).not.toContain("abab"));
  it("redacts bearer tokens, token= pairs and URL tokens", () => {
    expect(redactText("Authorization: Bearer abcdef123456789")).not.toContain("abcdef123456789");
    expect(redactText("token=hunter2hunter2")).not.toContain("hunter2");
    expect(redactText("GET /api/state?token=hunter2hunter2&x=1")).not.toContain("hunter2");
    expect(redactText("https://ntfy.sh/my-private-topic")).not.toContain("my-private-topic");
  });
  it("redacts by key name, deeply", () => {
    const out = redactDeep({ a: { walletSeed: SEED, apiKey: "x", note: `has ${SEED}` }, list: [{ password: "p" }] });
    const s = JSON.stringify(out);
    expect(s).not.toContain(SEED);
    expect(s).not.toContain('"p"');
  });
  it("safeJson never throws on cycles", () => {
    const o: Record<string, unknown> = {};
    o.self = o;
    expect(() => safeJson(o)).not.toThrow();
  });
  it("does not mangle ordinary text", () => expect(redactText("CEX XRP +34 bps — DEX UP gap 22 bps")).toBe("CEX XRP +34 bps — DEX UP gap 22 bps"));
});
