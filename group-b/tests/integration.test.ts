// Opt-in (writes to the real DB, incl. append-only audit rows): SENTINEL_INTEGRATION=1 npx vitest run tests/integration.test.ts
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { ensureDbExtras } from "@/lib/sentinel/db-extras";
import { ExecutionGateway } from "@/lib/sentinel/gateway";
import { SentinelHub } from "@/lib/sentinel/hub";
import { engage, release } from "@/lib/sentinel/killswitch";
import { MakerOrgan } from "@/lib/sentinel/organs/maker";
import type { TradeIntent } from "@/lib/sentinel/risk";
import { updateSettings } from "@/lib/sentinel/settings";
import type { MakerSnapshot, RadarSnapshot, WatchdogSnapshot } from "@/lib/sentinel/types";

const run = process.env.SENTINEL_INTEGRATION === "1" ? describe : describe.skip;

const intent = (o: Partial<TradeIntent> = {}): TradeIntent => ({
  id: `it-${Math.random().toString(36).slice(2)}`,
  recipe: "ladder",
  network: "testnet",
  side: "buy",
  xrp: 10,
  rungs: 1,
  slippageBps: 0,
  quoteAgeS: 1,
  freeReserveAfterXrp: 100,
  origin: "maker",
  limitPrice: 0.5,
  ...o,
});

run("integration", () => {
  beforeAll(async () => {
    await ensureDbExtras();
    await db.execute(sql`delete from sentinel_settings where key in ('settings','maker_session','killswitch')`);
    await db.execute(sql`delete from sentinel_maker_fills`);
    await db.execute(sql`delete from sentinel_maker_marks`);
  });
  afterAll(async () => {
    await release();
    await db.execute(sql`delete from sentinel_settings where key in ('settings','maker_session','killswitch')`);
    await db.execute(sql`delete from sentinel_maker_fills`);
    await db.execute(sql`delete from sentinel_maker_marks`);
  });

  it("gateway blocks, simulates, audits, and the audit log is immutable", async () => {
    const gw = new ExecutionGateway();
    const blocked = await gw.submit(intent());
    expect(blocked.status).toBe("blocked"); // maker mode off, no actionable gate
    expect(blocked.auditId).not.toBeNull();

    await updateSettings({ maker: { enabled: true } });
    const ok = await gw.submit(intent());
    expect(ok.status).toBe("simulated");
    expect(ok.detail).toMatch(/DRY RUN/);

    await expect(db.execute(sql`update sentinel_trade_log set detail = 'tamper'`)).rejects.toThrow();
    await expect(db.execute(sql`delete from sentinel_trade_log`)).rejects.toThrow();

    await engage("test");
    const killed = await gw.submit(intent());
    expect(killed.status).toBe("blocked");
    expect(killed.decision.reasons).toContain("kill switch engaged");
    await release();
  });

  it("maker quotes via the gateway, paper-fills on cross-through, and pauses on watchdog/kill", async () => {
    await updateSettings({
      radar: { network: "testnet" },
      maker: { enabled: true, resumeDelayS: 0, minRequoteIntervalS: 0, markEveryS: 1, quoteSizeXrp: 10 },
    });
    const hub = new SentinelHub();
    const maker = new MakerOrgan(hub);
    // Drive the organ without starting its timers.
    const m = maker as unknown as { rehydrate(): Promise<void>; tick(): Promise<void> };
    await m.rehydrate();

    const book = (bid: number, ask: number) => {
      const t = Date.now();
      hub.setState("radar", {
        ts: t,
        network: "testnet",
        pair: "XRP/RLUSD",
        cex: null,
        dex: { bid, ask, mid: (bid + ask) / 2, spreadBps: ((ask - bid) / ((ask + bid) / 2)) * 1e4, bidSizeXrp: 100, askSizeXrp: 100, ledgerIndex: 1, ts: t },
        history: [],
        errors: [],
      } satisfies RadarSnapshot);
    };
    const wd = (status: WatchdogSnapshot["feed"]["status"]) =>
      hub.setState("watchdog", {
        ts: Date.now(),
        feed: { status, detail: status, radarAgeS: 0, ledgerAgeS: 0, midUnchangedS: 0 },
        db: { ok: true },
        organs: [],
        lastPruneTs: null,
      } satisfies WatchdogSnapshot);
    const snap = () => hub.getState<MakerSnapshot>("maker")!;
    await new Promise((r) => setTimeout(r, 5));

    book(0.5, 0.5005);
    wd("ok");
    await m.tick();
    await new Promise((r) => setTimeout(r, 5));
    book(0.5, 0.5005);
    await m.tick();
    expect(snap().state).toBe("quoting");
    expect(snap().quotes.bid).not.toBeNull();
    expect(snap().quotes.ask).not.toBeNull();
    expect(snap().simulated).toBe(true);
    expect(snap().actionable).toBe(false);
    const bid = snap().quotes.bid!.price;

    // Book trades through our bid → paper buy fill.
    await new Promise((r) => setTimeout(r, 5));
    book(bid - 0.002, bid - 0.0015);
    await m.tick();
    expect(snap().stats.buys).toBe(1);
    expect(snap().inventory!.netXrp).toBeGreaterThan(0);

    // Watchdog not ok → pause, quotes withdrawn.
    book(0.5, 0.5005);
    wd("ledger_stalled");
    await m.tick();
    expect(snap().state).toBe("paused");
    expect(snap().reasons.join()).toMatch(/ledger_stalled/);
    expect(snap().quotes.bid).toBeNull();

    // Recovers, then the kill switch pauses it again.
    wd("ok");
    await m.tick();
    await m.tick();
    expect(snap().state).toBe("quoting");
    await engage("test");
    await m.tick();
    expect(snap().state).toBe("paused");
    expect(snap().reasons.join()).toMatch(/kill switch/);
    await release();

    // Toxic (wide) book pauses.
    book(0.4, 0.6);
    await m.tick();
    expect(snap().reasons.join()).toMatch(/toxic spread/);

    // Mainnet without confirmation is blocked by risk, not by the organ.
    await updateSettings({ radar: { network: "mainnet" }, maker: { confirmMainnet: false } });
  });

  it("maker is off by default (no explicit mode, no actionable gate)", async () => {
    await updateSettings({ maker: { enabled: false } });
    const hub = new SentinelHub();
    const maker = new MakerOrgan(hub);
    const m = maker as unknown as { rehydrate(): Promise<void>; tick(): Promise<void> };
    await m.rehydrate();
    await m.tick();
    expect(hub.getState<MakerSnapshot>("maker")!.state).toBe("off");
  });
});
