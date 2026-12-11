import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LIMITS, type TradeIntent } from "../src/lib/sentinel/risk";

const audit: { event: string; xrp: number }[] = [];
let killed = false;
let usageFail = false;

vi.mock("../src/lib/sentinel/store", () => ({
  appendAudit: async (e: { event: string; xrp: number }) => {
    audit.push(e);
    return { id: audit.length };
  },
  // usage derived from our in-memory audit log, like the real DB query
  tradeUsage: async () => {
    if (usageFail) throw new Error("db down");
    const done = audit.filter((a) => a.event === "simulated" || a.event === "executed");
    return { tradesLastHour: done.length, xrpLast24h: done.reduce((s, a) => s + a.xrp, 0) };
  },
}));
vi.mock("../src/lib/sentinel/settings", () => ({
  getSetting: async (k: string) => (k === "kill_switch" ? { engaged: killed, reason: "", ts: null } : DEFAULT_LIMITS),
}));

import { ExecutionGateway } from "../src/lib/sentinel/gateway";
import type { Signer } from "../src/lib/sentinel/signers";

const intent = (o: Partial<TradeIntent> = {}): TradeIntent => ({
  id: "x", recipe: "swap", network: "testnet", side: "buy", xrp: 10, slippageBps: 10,
  quoteAgeS: 1, freeReserveAfterXrp: 100, origin: "manual", ...o,
});

beforeEach(() => { audit.length = 0; killed = false; usageFail = false; });

describe("ExecutionGateway", () => {
  it("dry-run signer yields 'simulated' and is audited", async () => {
    const r = await new ExecutionGateway().submit(intent());
    expect(r.status).toBe("simulated");
    expect(audit.map((a) => a.event)).toEqual(["simulated"]);
  });
  it("blocked intents never reach the signer but are audited", async () => {
    const execute = vi.fn();
    const signer: Signer = { kind: "hot_wallet", live: true, execute };
    killed = true;
    const r = await new ExecutionGateway(signer).submit(intent());
    expect(r.status).toBe("blocked");
    expect(execute).not.toHaveBeenCalled();
    expect(audit[0].event).toBe("blocked");
  });
  it("concurrent submissions cannot jointly exceed the hourly cap", async () => {
    const gw = new ExecutionGateway();
    const results = await Promise.all(Array.from({ length: DEFAULT_LIMITS.maxTradesPerHour + 4 }, () => gw.submit(intent({ xrp: 1 }))));
    expect(results.filter((r) => r.status === "simulated")).toHaveLength(DEFAULT_LIMITS.maxTradesPerHour);
    expect(results.filter((r) => r.status === "blocked")).toHaveLength(4);
  });
  it("fails CLOSED when risk evaluation errors", async () => {
    usageFail = true;
    const execute = vi.fn();
    const r = await new ExecutionGateway({ kind: "hot_wallet", live: true, execute }).submit(intent());
    expect(r.status).toBe("blocked");
    expect(execute).not.toHaveBeenCalled();
  });
  it("signer errors become 'failed' audit entries (and do not consume caps)", async () => {
    const signer: Signer = { kind: "hot_wallet", live: true, execute: async () => { throw new Error("tecUNFUNDED"); } };
    const r = await new ExecutionGateway(signer).submit(intent());
    expect(r.status).toBe("failed");
    expect(audit[0].xrp).toBe(0);
  });
  it("a live signer records 'executed' with the real notional", async () => {
    const signer: Signer = { kind: "hot_wallet", live: true, execute: async () => ({ txHash: "AB", detail: "ok" }) };
    const r = await new ExecutionGateway(signer).submit(intent({ xrp: 12 }));
    expect(r.status).toBe("executed");
    expect(audit[0]).toMatchObject({ event: "executed", xrp: 12 });
  });
});
