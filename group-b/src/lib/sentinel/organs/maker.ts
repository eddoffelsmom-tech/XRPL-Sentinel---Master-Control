// Maker organ (Item 6): two-sided passive quotes, ALWAYS through getGateway().submit() (origin 'maker').
// This build only has a DryRunSigner, so fills are PAPER fills from a conservative cross-through model.
// All maker data is simulated: never actionable, never mixed into live statistics.
import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { sentinelMakerFills, sentinelMakerMarks, sentinelSettings } from "@/db/schema";
import { getGateway } from "../gateway";
import { isEngaged } from "../killswitch";
import {
  bookHealth,
  computeQuotes,
  paperFills,
  requoteDecision,
  roundTrips,
  volatilityBps,
  walkForward,
  type DeltaMark,
  type Fill,
  type QuoteParams,
  type WalkForwardResult,
} from "../maker-math";
import { Organ, type Alert, type Field, type Hub } from "../organ";
import type { TradeIntent } from "../risk";
import { getSettings, peekSettings, type SentinelSettings } from "../settings";
import type { MakerQuote, MakerSnapshot, PortfolioSnapshot, RadarSnapshot, WatchdogSnapshot } from "../types";

type Side = "buy" | "sell";
type Dex = NonNullable<RadarSnapshot["dex"]>;
const SIDES: Side[] = ["buy", "sell"];
const MAX_MARKS = 20_000;

export class MakerOrgan extends Organ {
  readonly id = "maker";
  readonly name = "Maker (paper)";
  readonly description = "Two-sided passive quoting via the execution gateway; paper fills; walk-forward vs not quoting.";
  readonly requires = ["radar", "watchdog"];
  readonly configSchema: Field[] = [
    { key: "maker.enabled", label: "Explicit maker mode", type: "boolean", default: false },
    { key: "maker.quoteSizeXrp", label: "Quote size (XRP)", type: "number", default: 25 },
    { key: "maker.baseHalfSpreadBps", label: "Base half-spread (bps)", type: "number", default: 15 },
  ];

  private session: { startXrp: number; startQuote: number; startedAt: number } | null = null;
  private x = 0;
  private c = 0;
  private fills: Fill[] = [];
  private marks: DeltaMark[] = [];
  private pendingMarks: { ts: Date; mid: number; xrp: number; quote: number; delta: number }[] = [];
  private quotes: Record<Side, MakerQuote | null> = { buy: null, sell: null };
  private lastPlaced: Record<Side, number> = { buy: 0, sell: 0 };
  private placedLog: number[] = [];
  private mids: number[] = [];
  private lastMid: number | null = null;
  private lastMoveBps: number | null = null;
  private lastActionable = 0;
  private wasPaused = true;
  private resumeAt = 0;
  private lastMarkTs = 0;
  private lastFlush = 0;
  private wf: { at: number; result: WalkForwardResult } | null = null;
  private lastBlock: { ts: number; reasons: string[] } | null = null;
  private lastState: MakerSnapshot["state"] | null = null;
  private lastParams: MakerSnapshot["params"] = { halfSpreadBps: null, volBps: null, skewBps: null };

  constructor(hub: Hub) {
    super(hub);
  }

  protected async onStart(): Promise<void> {
    await this.rehydrate();
    this.subscribe<Alert>("alert", (a) => {
      // Only real (non-simulated) actionable radar alerts open the gate.
      if (a.actionable === true && a.simulated !== true && a.source === "radar") this.lastActionable = Date.now();
    });
    this.every("tick", () => peekSettings().maker.tickS * 1000, () => this.tick());
  }

  protected async onStop(): Promise<void> {
    this.quotes = { buy: null, sell: null };
    await this.flushMarks().catch(() => undefined);
  }

  // ───────────── persistence ─────────────

  private async rehydrate(): Promise<void> {
    const s = await getSettings();
    const rows = await db.select().from(sentinelSettings).where(eq(sentinelSettings.key, "maker_session"));
    let sess = rows[0]?.value as { startXrp: number; startQuote: number; startedAt: number } | undefined;
    if (!sess) {
      sess = { startXrp: s.maker.paperStartXrp, startQuote: s.maker.paperStartQuote, startedAt: Date.now() };
      await db.insert(sentinelSettings).values({ key: "maker_session", value: sess }).onConflictDoNothing();
    }
    this.session = sess;
    this.x = sess.startXrp;
    this.c = sess.startQuote;
    const fills = await db.select().from(sentinelMakerFills).where(eq(sentinelMakerFills.simulated, true)).orderBy(asc(sentinelMakerFills.ts));
    this.fills = [];
    for (const f of fills) {
      const fill: Fill = { ts: f.ts.getTime(), side: f.side as Side, price: f.price, xrp: f.xrp, feeQuote: f.feeQuote };
      this.fills.push(fill);
      this.applyToInventory(fill);
    }
    const marks = await db.select().from(sentinelMakerMarks).where(eq(sentinelMakerMarks.simulated, true)).orderBy(desc(sentinelMakerMarks.ts)).limit(MAX_MARKS);
    this.marks = marks.reverse().map((m) => ({ ts: m.ts.getTime(), delta: m.delta }));
    this.lastMarkTs = this.marks.at(-1)?.ts ?? 0;
  }

  private async flushMarks(): Promise<void> {
    if (!this.pendingMarks.length) return;
    const batch = this.pendingMarks.splice(0);
    try {
      await db.insert(sentinelMakerMarks).values(batch.map((m) => ({ ...m, simulated: true })));
    } catch (e) {
      this.pendingMarks.unshift(...batch);
      throw e;
    }
  }

  // ───────────── accounting ─────────────

  private applyToInventory(f: Fill): void {
    if (f.side === "buy") {
      this.x += f.xrp;
      this.c -= f.price * f.xrp + f.feeQuote;
    } else {
      this.x -= f.xrp;
      this.c += f.price * f.xrp - f.feeQuote;
    }
  }

  private deltaAt(mid: number): number {
    const s = this.session!;
    return (this.x - s.startXrp) * mid + (this.c - s.startQuote);
  }

  private async recordFill(q: MakerQuote, mid: number, m: SentinelSettings["maker"], now: number): Promise<void> {
    const feeQuote = (q.price * q.xrp * m.feeBps) / 1e4;
    const fill: Fill = { ts: now, side: q.side, price: q.price, xrp: q.xrp, feeQuote };
    // affordability re-check at fill time
    if (q.side === "sell" && this.x < q.xrp) return;
    if (q.side === "buy" && this.c < q.price * q.xrp + feeQuote) return;
    this.applyToInventory(fill);
    this.fills.push(fill);
    this.quotes[q.side] = null;
    await db
      .insert(sentinelMakerFills)
      .values({ quoteId: q.id, side: q.side, price: q.price, xrp: q.xrp, feeQuote, midAtFill: mid, simulated: true })
      .catch((e) => this.log.warn("fill persist failed", e));
    this.wf = null;
  }

  private walkForwardCached(m: SentinelSettings["maker"], now: number): WalkForwardResult | null {
    if (this.marks.length < 2) return null;
    if (!this.wf || now - this.wf.at > 30_000) {
      this.wf = { at: now, result: walkForward(this.marks, { windowMs: m.walkForwardWindowS * 1000, minWindows: m.walkForwardMinWindows, z: m.walkForwardZ }) };
    }
    return this.wf.result;
  }

  // ───────────── main loop ─────────────

  private async tick(): Promise<void> {
    const s = await getSettings();
    const m = s.maker;
    const now = Date.now();
    const radar = this.hub.getState<RadarSnapshot>("radar");
    const wd = this.hub.getState<WatchdogSnapshot>("watchdog");
    const dex = radar?.dex ?? null;
    const bookAgeS = dex ? (now - dex.ts) / 1000 : Infinity;
    const fresh = dex !== null && bookAgeS <= m.maxBookAgeS && dex.mid !== null && dex.bid !== null && dex.ask !== null;

    if (fresh && dex) {
      this.observe(dex.mid as number);
      for (const side of SIDES) {
        const q = this.quotes[side];
        if (!q) continue;
        if (now >= q.expiresTs + m.quoteTtlS * 1000) this.quotes[side] = null; // hard expiry safety net
        else if (!q.live && dex.ts > q.bookTs && paperFills(side, q.price, dex)) await this.recordFill(q, dex.mid as number, m, now);
      }
      await this.maybeMark(dex.mid as number, m, now);
    }

    const gateActive = now - this.lastActionable <= m.gateTtlS * 1000;
    const mode: MakerSnapshot["mode"] = m.enabled ? "explicit" : gateActive ? "gate" : "none";
    const reasons: string[] = [];

    if (mode === "none") {
      this.quotes = { buy: null, sell: null };
      this.wasPaused = true;
      this.publish(s, "off", mode, ["maker mode is off and there is no recent actionable signal"], dex, now);
      return;
    }

    if (!fresh) reasons.push(dex ? `book stale or incomplete (${Number.isFinite(bookAgeS) ? bookAgeS.toFixed(0) + "s" : "n/a"})` : "no book data");
    if (!wd) reasons.push("watchdog has not reported");
    else if ((now - wd.ts) / 1000 > m.watchdogMaxAgeS) reasons.push("watchdog snapshot is stale");
    else if (wd.feed.status !== "ok") reasons.push(`watchdog feed status ${wd.feed.status}: ${wd.feed.detail}`);
    if (await isEngaged()) reasons.push("kill switch engaged");
    if (fresh && dex) {
      const h = bookHealth(dex, { toxicSpreadBps: m.toxicSpreadBps, toxicMoveBps: m.toxicMoveBps, lastMoveBps: this.lastMoveBps });
      if (!h.ok) reasons.push(h.reason as string);
    }
    const wf = this.walkForwardCached(m, now);
    if (m.autoPauseOnNegativeEdge && wf?.worseThanHold) {
      reasons.push(`walk-forward: quoting is statistically worse than not quoting (mean ${wf.meanDelta.toFixed(3)}/window)`);
    }

    if (reasons.length || !fresh || !dex) {
      this.quotes = { buy: null, sell: null }; // paper cancel
      this.wasPaused = true;
      this.publish(s, "paused", mode, reasons, dex, now);
      return;
    }
    if (this.wasPaused) {
      this.wasPaused = false;
      this.resumeAt = now + m.resumeDelayS * 1000;
    }
    if (now < this.resumeAt) {
      this.publish(s, "paused", mode, [`resume cooldown ${Math.ceil((this.resumeAt - now) / 1000)}s`], dex, now);
      return;
    }

    await this.requote(s, dex, mode === "gate", bookAgeS, now);
    this.publish(s, "quoting", mode, [], dex, now);
  }

  private observe(mid: number): void {
    this.lastMoveBps = this.lastMid ? ((mid - this.lastMid) / this.lastMid) * 1e4 : null;
    this.lastMid = mid;
    this.mids.push(mid);
    if (this.mids.length > 600) this.mids.shift();
  }

  private async maybeMark(mid: number, m: SentinelSettings["maker"], now: number): Promise<void> {
    if (now - this.lastMarkTs >= m.markEveryS * 1000) {
      this.lastMarkTs = now;
      const delta = this.deltaAt(mid);
      this.marks.push({ ts: now, delta });
      if (this.marks.length > MAX_MARKS) this.marks.shift();
      this.pendingMarks.push({ ts: new Date(now), mid, xrp: this.x, quote: this.c, delta });
      this.wf = null;
    }
    if (this.pendingMarks.length && now - this.lastFlush >= 30_000) {
      this.lastFlush = now;
      await this.flushMarks().catch((e) => this.log.warn("mark flush failed", e));
    }
  }

  private async requote(s: SentinelSettings, dex: Dex, gate: boolean, bookAgeS: number, now: number): Promise<void> {
    const m = s.maker;
    const sess = this.session!;
    const params: QuoteParams = {
      baseHalfSpreadBps: m.baseHalfSpreadBps,
      minHalfSpreadBps: m.minHalfSpreadBps,
      maxHalfSpreadBps: m.maxHalfSpreadBps,
      volWidenK: m.volWidenK,
      skewBpsAtMax: m.skewBpsAtMax,
      maxInventoryXrp: m.maxInventoryXrp,
    };
    const vol = volatilityBps(this.mids.slice(-m.volWindow));
    const tg = computeQuotes({ bid: dex.bid as number, ask: dex.ask as number }, dex.mid as number, vol, this.x - sess.startXrp, params);
    this.lastParams = { halfSpreadBps: tg.halfSpreadBps, volBps: vol, skewBps: tg.skewBps };

    const slotFree = this.slotFreeXrp(m.slotAddress);
    this.placedLog = this.placedLog.filter((t) => t > now - 3600_000);

    for (const side of SIDES) {
      const px = side === "buy" ? tg.bid : tg.ask;
      let size = 0;
      if (px !== null) {
        const room = side === "buy" ? this.c / (px * (1 + m.feeBps / 1e4)) : this.x - s.limits.minFreeReserveXrp;
        size = Math.min(m.quoteSizeXrp, Math.max(0, room));
        if (size < m.minQuoteXrp) size = 0;
        size = Math.floor(size * 1e4) / 1e4;
      }
      const target = px !== null && size > 0 ? px : null;
      const existing = this.quotes[side];
      const decision = requoteDecision(existing, target, this.lastPlaced[side], now, {
        minIntervalMs: m.minRequoteIntervalS * 1000,
        thresholdBps: m.requoteThresholdBps,
      });
      if (decision === "cancel") {
        this.quotes[side] = null;
        continue;
      }
      if (decision !== "place" || target === null) continue;
      if (this.placedLog.length >= s.limits.maxMakerQuotesPerHour) continue; // local budget; gateway enforces too

      const paperFree = side === "sell" ? this.x - size : this.x;
      const intent: TradeIntent = {
        id: `mk-${side}-${now}-${Math.random().toString(36).slice(2, 8)}`,
        recipe: "ladder",
        network: (this.hub.getState<RadarSnapshot>("radar")?.network ?? s.radar.network) as TradeIntent["network"],
        side,
        xrp: size,
        rungs: 1,
        slippageBps: 0,
        quoteAgeS: bookAgeS,
        freeReserveAfterXrp: slotFree === null ? paperFree : Math.min(paperFree, slotFree - (side === "sell" ? size : 0)),
        origin: "maker",
        signalActionable: gate,
        confirmMainnet: m.confirmMainnet,
        limitPrice: target,
      };
      this.lastPlaced[side] = now; // throttle retries whatever the outcome
      const res = await getGateway().submit(intent);
      if (res.status === "simulated" || res.status === "executed") {
        this.placedLog.push(now);
        this.quotes[side] = {
          id: intent.id,
          side,
          price: target,
          xrp: size,
          placedTs: now,
          expiresTs: now + m.quoteTtlS * 1000,
          bookTs: dex.ts,
          live: res.status === "executed", // live fills need ledger reconciliation (not built): never paper-filled
        };
      } else {
        this.lastBlock = { ts: now, reasons: res.status === "blocked" ? res.decision.reasons : [res.detail] };
      }
    }
  }

  private slotFreeXrp(address: string): number | null {
    if (!address) return null;
    const p = this.hub.getState<PortfolioSnapshot>("portfolio");
    const a = p?.accounts.find((x) => x.address === address && x.status === "ok");
    return a ? a.freeXrp : 0; // configured slot but no fresh data → 0 → risk blocks (fail closed)
  }

  // ───────────── snapshot ─────────────

  private publish(s: SentinelSettings, state: MakerSnapshot["state"], mode: MakerSnapshot["mode"], reasons: string[], dex: Dex | null, now: number): void {
    const m = s.maker;
    const sess = this.session;
    const mid = dex?.mid ?? this.lastMid;
    const rt = roundTrips(this.fills);
    const buys = this.fills.filter((f) => f.side === "buy").length;
    const equity = sess && mid ? this.x * mid + this.c : 0;
    const hold = sess && mid ? sess.startXrp * mid + sess.startQuote : 0;
    const q = (side: Side) => this.quotes[side];

    const snap: MakerSnapshot = {
      ts: now,
      simulated: true,
      actionable: false,
      pair: `XRP/${s.radar.quoteCurrency}`,
      state,
      mode,
      reasons,
      params: this.lastParams,
      book:
        dex && dex.bid !== null && dex.ask !== null && dex.mid !== null
          ? { bid: dex.bid, ask: dex.ask, mid: dex.mid, spreadBps: dex.spreadBps }
          : null,
      quotes: { bid: q("buy"), ask: q("sell") },
      inventory: sess
        ? { xrp: this.x, quote: this.c, startXrp: sess.startXrp, startQuote: sess.startQuote, netXrp: this.x - sess.startXrp, equityQuote: equity, holdEquityQuote: hold }
        : null,
      stats: {
        fills: this.fills.length,
        buys,
        sells: this.fills.length - buys,
        roundTrips: rt.trips.length,
        winningTrips: rt.trips.filter((t) => t.pnlQuote > 0).length,
        realizedPnlQuote: rt.realizedQuote,
        feesQuote: this.fills.reduce((a, f) => a + f.feeQuote, 0),
        openLotXrp: rt.openLotXrp,
        deltaVsHoldQuote: sess && mid ? this.deltaAt(mid) : 0,
      },
      walkForward: this.walkForwardCached(m, now),
      quoteBudget: { lastHour: this.placedLog.filter((t) => t > now - 3600_000).length, max: s.limits.maxMakerQuotesPerHour },
      lastBlock: this.lastBlock,
      resumeAt: this.resumeAt > now ? this.resumeAt : null,
    };
    this.hub.setState("maker", snap);

    if (state !== this.lastState) {
      if (this.lastState !== null && (state === "paused" || this.lastState === "paused")) {
        this.hub.notify({
          severity: state === "paused" ? "warn" : "info",
          source: "maker",
          title: state === "paused" ? "Maker paused" : `Maker ${state}`,
          body: reasons.join("; ") || undefined,
          actionable: false,
          simulated: true,
        });
      }
      this.lastState = state;
    }
  }
}
