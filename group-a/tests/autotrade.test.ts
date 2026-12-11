import { describe, expect, it, vi } from "vitest";
import { feeBps, freeReserveAfter, netEdge, prepareFire } from "@/lib/sentinel/fire";
import { Hub } from "@/lib/sentinel/hub";
import { AutoTradeOrgan } from "@/lib/sentinel/organs/autotrade";
import { DEFAULT_CONFIG, type SentinelConfig } from "@/lib/sentinel/settings";
import type { SubmitResult } from "@/lib/sentinel/types";
import { alertEv, fakeMarket, signal } from "./helpers";

const cfg = (over: Partial<SentinelConfig["autotrade"]> = {}): SentinelConfig => ({
  ...DEFAULT_CONFIG,
  autotrade: { ...DEFAULT_CONFIG.autotrade, enabled: true, cooldownS: 0, ...over },
});

const okResult = (status: SubmitResult["status"] = "simulated"): SubmitResult => ({
  status,
  decision: { allow: true, reasons: [], checks: [] },
  auditId: 1,
  detail: "ok",
});

function setup(over: { config?: SentinelConfig; market?: Parameters<typeof fakeMarket>[0]; result?: SubmitResult } = {}) {
  const hub = new Hub();
  const gateway = {
    submit: vi.fn(async () => over.result ?? okResult()),
    panicCancel: vi.fn(async () => ({ status: "executed" as const, cancelled: 2, detail: "cancelled 2/2", auditId: 1 })),
  };
  const organ = new AutoTradeOrgan(
    { gateway, market: fakeMarket(over.market), getConfig: async () => over.config ?? cfg(), engage: vi.fn(async () => undefined) },
    hub,
  );
  return { hub, gateway, organ };
}

describe("edge math", () => {
  it("gap must STRICTLY exceed spread + fees", () => {
    expect(netEdge(20, 10, 5).ok).toBe(true);
    expect(netEdge(15, 10, 5).ok).toBe(false);
    expect(netEdge(14, 10, 5).ok).toBe(false);
    expect(netEdge(20, 10, 5, 6).ok).toBe(false); // AMM pool fee counts
    expect(netEdge(Number.NaN, 0, 0).ok).toBe(false);
  });
  it("fees in bps scale with tx count and size", () => {
    expect(feeBps(0.00001, 6, 10)).toBeCloseTo(0.06);
  });
  it("reserve: sells spend XRP, every ladder rung locks an owner reserve", () => {
    const acct = { balanceXrp: 0, ownerCount: 0, reserveBaseXrp: 1, reserveIncXrp: 0.2, freeXrp: 100, fetchedAt: 0, synthetic: false };
    expect(freeReserveAfter("buy", 10, "swap", 0, acct)).toBe(100);
    expect(freeReserveAfter("sell", 10, "swap", 0, acct)).toBe(90);
    expect(freeReserveAfter("sell", 10, "ladder", 4, acct)).toBeCloseTo(89.2);
  });
});

describe("AutoTradeOrgan", () => {
  it("ignores anything that is not an actionable, live, signal-bearing alert", async () => {
    const { organ, gateway } = setup();
    for (const a of [
      alertEv({ actionable: false }),
      alertEv({ actionable: undefined }),
      alertEv({ simulated: true }),
      alertEv({ signal: undefined }),
    ]) {
      expect((await organ.handleAlert(a)).action).toBe("ignored");
    }
    expect(gateway.submit).not.toHaveBeenCalled();
  });

  it("hub marks simulated alerts non-actionable even if the producer says otherwise", () => {
    const hub = new Hub();
    const seen: boolean[] = [];
    hub.bus.subscribe<{ actionable?: boolean }>("alert", (a) => { seen.push(a.actionable === true); });
    hub.notify({ kind: "k", severity: "info", title: "t", actionable: true, simulated: true });
    expect(seen).toEqual([false]);
  });

  it("is off by default", async () => {
    const { organ, gateway } = setup({ config: { ...DEFAULT_CONFIG } });
    expect((await organ.handleAlert(alertEv())).reason).toMatch(/disabled/);
    expect(gateway.submit).not.toHaveBeenCalled();
  });

  it("skips when gap <= spread + fees", async () => {
    const { organ, gateway } = setup();
    const d = await organ.handleAlert(alertEv({ signal: signal({ gapBps: 10, spreadBps: 10 }) }));
    expect(d.action).toBe("skipped");
    expect(d.reason).toMatch(/gap/);
    expect(gateway.submit).not.toHaveBeenCalled();
  });

  it("skips when the edge was already consumed by the DEX", async () => {
    const { organ, gateway } = setup({
      market: { bookTop: async () => ({ bid: 2.0099, ask: 2.0101, mid: 2.01, spreadBps: 10, fetchedAt: Date.now() }) },
    });
    const d = await organ.handleAlert(alertEv({ signal: signal({ gapBps: 40, dexMid: 2 }) }));
    expect(d.reason).toMatch(/already consumed/);
    expect(gateway.submit).not.toHaveBeenCalled();
  });

  it("skips when the fire-time route check vetoes", async () => {
    const { organ, gateway } = setup({
      market: { quoteRoutes: async () => [{ route: "clob", price: null, feeBps: 0 }, { route: "amm", price: null, feeBps: 0 }, { route: "path_find", price: null, feeBps: 0 }] },
    });
    expect((await organ.handleAlert(alertEv())).reason).toMatch(/route check/);
    expect(gateway.submit).not.toHaveBeenCalled();
  });

  it("submits an origin=radar intent with signalActionable through the gateway", async () => {
    const { organ, gateway } = setup();
    const d = await organ.handleAlert(alertEv({ signal: signal({ direction: "down", quoteAgeS: 2 }) }));
    expect(d.action).toBe("submitted");
    expect(gateway.submit).toHaveBeenCalledTimes(1);
    const i = (gateway.submit.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(i).toMatchObject({ origin: "radar", signalActionable: true, side: "sell", recipe: "swap", network: "testnet", confirmMainnet: false });
    expect(i.quoteAgeS as number).toBeGreaterThanOrEqual(2);
    expect(i.freeReserveAfterXrp).toBe(90); // 100 free − 10 XRP sold
  });

  it("ladder config builds a ladder intent with rungs", async () => {
    const { organ, gateway } = setup({ config: cfg({ recipe: "ladder", rungs: 4, xrp: 20 }) });
    await organ.handleAlert(alertEv());
    expect((gateway.submit.mock.calls[0] as unknown[])[0]).toMatchObject({ recipe: "ladder", rungs: 4, xrp: 20 });
  });

  it("honours the cooldown", async () => {
    const { organ, gateway } = setup({ config: cfg({ cooldownS: 120 }) });
    expect((await organ.handleAlert(alertEv({ id: 1 }))).action).toBe("submitted");
    expect((await organ.handleAlert(alertEv({ id: 2 }))).reason).toMatch(/cooldown/);
    expect(gateway.submit).toHaveBeenCalledTimes(1);
  });

  it("serializes concurrent alerts (cooldown can't be raced)", async () => {
    const { organ, gateway } = setup({ config: cfg({ cooldownS: 120 }) });
    await Promise.all([organ.handleAlert(alertEv({ id: 1 })), organ.handleAlert(alertEv({ id: 2 })), organ.handleAlert(alertEv({ id: 3 }))]);
    expect(gateway.submit).toHaveBeenCalledTimes(1);
  });

  it("notifies on executed/failed results", async () => {
    const { organ, hub } = setup({ result: okResult("failed") });
    const titles: string[] = [];
    hub.bus.subscribe<{ title: string }>("alert", (a) => { titles.push(a.title); });
    await organ.handleAlert(alertEv());
    expect(titles.some((t) => /failed/.test(t))).toBe(true);
  });

  it("panic-cancels all open offers when the kill switch engages (cancelOnKill)", async () => {
    const { organ, gateway, hub } = setup();
    await organ.start();
    hub.bus.emit("kill", { engaged: true, reason: "test" });
    await new Promise((r) => setTimeout(r, 20));
    expect(gateway.panicCancel).toHaveBeenCalledTimes(1);
    await organ.stop();
    hub.bus.emit("kill", { engaged: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(gateway.panicCancel).toHaveBeenCalledTimes(1); // subscription auto-cleaned on stop
  });

  it("does not cancel on kill when cancelOnKill=false", async () => {
    const config = cfg();
    config.autotrade.cancelOnKill = false;
    const { organ, gateway, hub } = setup({ config });
    await organ.start();
    hub.bus.emit("kill", { engaged: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(gateway.panicCancel).not.toHaveBeenCalled();
    await organ.stop();
  });

  it("publishes a read-only snapshot for the UI", async () => {
    const { organ, hub } = setup();
    await organ.handleAlert(alertEv());
    await organ.publish();
    const s = hub.getState<{ counts: { submitted: number }; decisions: unknown[] }>("autotrade");
    expect(s?.counts.submitted).toBe(1);
    expect(Object.isFrozen(s)).toBe(true);
  });
});

describe("prepareFire", () => {
  it("returns a ladder pre-flight summary (avg price, slippage, reserve impact)", async () => {
    const p = await prepareFire(fakeMarket(), DEFAULT_CONFIG, { side: "buy", kind: "ladder", xrp: 40, rungs: 4, slippageBps: 30, signal: signal() });
    expect(p.ok).toBe(true);
    expect(p.summary).toMatch(/avg .*vs mid/);
    expect(p.summary).toMatch(/reserve impact 0.8 XRP/);
  });
});
