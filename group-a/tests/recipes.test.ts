import { describe, expect, it, vi } from "vitest";
import { Hub } from "@/lib/sentinel/hub";
import { RecipesOrgan } from "@/lib/sentinel/organs/recipes";
import { DEFAULT_CONFIG, type ArmedRecipe } from "@/lib/sentinel/settings";
import type { SubmitResult } from "@/lib/sentinel/types";
import { alertEv, fakeMarket, signal } from "./helpers";

const recipe = (over: Partial<ArmedRecipe> = {}): ArmedRecipe => ({
  id: "r1",
  name: "test recipe",
  armed: true,
  kind: "swap",
  sides: "both",
  network: "testnet",
  xrp: 10,
  rungs: 4,
  slippageBps: 30,
  maxLeadBps: 100,
  maxQuoteAgeS: 10,
  oneShot: false,
  ...over,
});

const result = (status: SubmitResult["status"] = "simulated"): SubmitResult => ({
  status, decision: { allow: true, reasons: [], checks: [] }, auditId: 1, detail: "ok",
});

function setup(items: ArmedRecipe[], opts: { market?: Parameters<typeof fakeMarket>[0]; now?: () => number; status?: SubmitResult["status"] } = {}) {
  const hub = new Hub();
  let store = items;
  const gateway = { submit: vi.fn(async () => result(opts.status)) };
  const organ = new RecipesOrgan(
    {
      gateway,
      market: fakeMarket(opts.market),
      getConfig: async () => DEFAULT_CONFIG,
      load: async () => store,
      save: async (x) => { store = x; },
      now: opts.now,
    },
    hub,
  );
  return { hub, gateway, organ, get store() { return store; } };
}

describe("RecipesOrgan — firing", () => {
  it("fires an armed recipe on an actionable alert (origin=recipe, via gateway)", async () => {
    const t = setup([recipe()]);
    await t.organ.handleAlert(alertEv());
    expect(t.gateway.submit).toHaveBeenCalledTimes(1);
    expect((t.gateway.submit.mock.calls[0] as unknown[])[0]).toMatchObject({ origin: "recipe", signalActionable: true, side: "buy" });
    expect(t.store[0].lastFiredAt).toBeTruthy();
  });

  it("ignores non-actionable and simulated alerts", async () => {
    const t = setup([recipe()]);
    await t.organ.handleAlert(alertEv({ actionable: false }));
    await t.organ.handleAlert(alertEv({ simulated: true }));
    expect(t.gateway.submit).not.toHaveBeenCalled();
  });

  it("does nothing for disarmed recipes", async () => {
    const t = setup([recipe({ armed: false })]);
    await t.organ.handleAlert(alertEv());
    expect(t.gateway.submit).not.toHaveBeenCalled();
  });

  it("refuses when lead_bps > max_lead_bps (or non-finite) but stays armed", async () => {
    const t = setup([recipe({ maxLeadBps: 30 })]);
    await t.organ.handleAlert(alertEv({ signal: signal({ leadBps: 31 }) }));
    await t.organ.handleAlert(alertEv({ signal: signal({ leadBps: Number.NaN }) }));
    expect(t.gateway.submit).not.toHaveBeenCalled();
    expect(t.store[0].armed).toBe(true);
    await t.organ.handleAlert(alertEv({ signal: signal({ leadBps: 30 }) })); // boundary: ≤ is allowed
    expect(t.gateway.submit).toHaveBeenCalledTimes(1);
  });

  it("respects the side filter", async () => {
    const t = setup([recipe({ sides: "sell" })]);
    await t.organ.handleAlert(alertEv()); // up → buy
    expect(t.gateway.submit).not.toHaveBeenCalled();
    await t.organ.handleAlert(alertEv({ signal: signal({ direction: "down" }) }));
    expect(t.gateway.submit).toHaveBeenCalledTimes(1);
  });

  it("route check at fire time: path_find materially cheaper than CLOB/AMM → no fire", async () => {
    const t = setup([recipe()], {
      market: {
        quoteRoutes: async () => [
          { route: "clob", price: 2.001, feeBps: 0 },
          { route: "amm", price: null, feeBps: 0 },
          { route: "path_find", price: 1.99, feeBps: 0 },
        ],
      },
    });
    await t.organ.handleAlert(alertEv());
    expect(t.gateway.submit).not.toHaveBeenCalled();
  });

  it("one-shot recipes disarm after the first non-blocked attempt", async () => {
    const t = setup([recipe({ oneShot: true })]);
    await t.organ.handleAlert(alertEv({ id: 1 }));
    expect(t.store[0]).toMatchObject({ armed: false, disarmedReason: "one-shot fired" });
    await t.organ.handleAlert(alertEv({ id: 2 }));
    expect(t.gateway.submit).toHaveBeenCalledTimes(1);
  });

  it("one-shot stays armed when the gateway blocked the attempt", async () => {
    const t = setup([recipe({ oneShot: true })], { status: "blocked" });
    await t.organ.handleAlert(alertEv());
    expect(t.store[0].armed).toBe(true);
  });

  it("re-fire guard: the same recipe cannot fire twice within 60s", async () => {
    const t = setup([recipe()]);
    await t.organ.handleAlert(alertEv({ id: 1 }));
    await t.organ.handleAlert(alertEv({ id: 2 }));
    expect(t.gateway.submit).toHaveBeenCalledTimes(1);
  });
});

describe("RecipesOrgan — auto-disarm", () => {
  it("disarms (and does not fire) when the quote is older than maxQuoteAgeS at fire time", async () => {
    const t = setup([recipe({ maxQuoteAgeS: 10 })]);
    const notes: string[] = [];
    t.hub.bus.subscribe<{ title: string }>("alert", (a) => { notes.push(a.title); });
    await t.organ.handleAlert(alertEv({ signal: signal({ quoteAgeS: 15 }) }));
    expect(t.gateway.submit).not.toHaveBeenCalled();
    expect(t.store[0].armed).toBe(false);
    expect(t.store[0].disarmedReason).toMatch(/quote age at fire/);
    expect(notes.some((n) => /auto-disarmed/.test(n))).toBe(true);
  });

  it("sweep disarms when the radar's DEX quote is stale", async () => {
    const now = 1_000_000;
    const t = setup([recipe({ maxQuoteAgeS: 10 })], { now: () => now });
    t.hub.setState("radar", { dex: { ts: now - 30_000 } });
    await t.organ.sweep();
    expect(t.store[0]).toMatchObject({ armed: false });
    expect(t.store[0].disarmedReason).toMatch(/30\.0s > 10s/);
  });

  it("sweep keeps recipes armed while the quote is fresh", async () => {
    const now = 1_000_000;
    const t = setup([recipe()], { now: () => now });
    t.hub.setState("radar", { dex: { ts: now - 2_000 } });
    await t.organ.sweep();
    expect(t.store[0].armed).toBe(true);
    expect(t.hub.getState<{ quoteAgeS: number }>("recipes")?.quoteAgeS).toBeCloseTo(2);
  });

  it("sweep disarms when the quote cannot be obtained at all (fail closed)", async () => {
    const t = setup([recipe()], { market: { bookTop: async () => { throw new Error("ws down"); } } });
    await t.organ.sweep();
    expect(t.store[0].armed).toBe(false);
    expect(t.store[0].disarmedReason).toMatch(/unknown/);
  });

  it("sweep disarms expired recipes", async () => {
    const now = Date.parse("2030-01-01T00:00:00Z");
    const t = setup([recipe({ expiresAt: "2029-12-31T00:00:00Z" })], { now: () => now });
    await t.organ.sweep();
    expect(t.store[0]).toMatchObject({ armed: false, disarmedReason: "expired" });
  });

  it("does not touch the network when nothing is armed", async () => {
    const bookTop = vi.fn();
    const t = setup([recipe({ armed: false })], { market: { bookTop } });
    await t.organ.sweep();
    expect(bookTop).not.toHaveBeenCalled();
  });

  it("publishes a read-only snapshot", async () => {
    const t = setup([recipe()]);
    t.hub.setState("radar", { dex: { ts: Date.now() } });
    await t.organ.sweep();
    const s = t.hub.getState<{ items: { id: string; armed: boolean }[] }>("recipes");
    expect(s?.items[0]).toMatchObject({ id: "r1", armed: true });
  });
});
