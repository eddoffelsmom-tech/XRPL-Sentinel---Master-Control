import type { ExecutionGateway } from "../gateway";
import type { Hub } from "../hub";
import { ageAtFire, prepareFire, sideFromDirection } from "../fire";
import { Organ } from "../organ";
import { getConfig, getRecipes, saveRecipes, type ArmedRecipe, type SentinelConfig } from "../settings";
import type { AlertEvent, SubmitResult, TradeIntent } from "../types";
import type { MarketAccess } from "../xrpl-types";

export interface RecipeDeps {
  gateway: Pick<ExecutionGateway, "submit">;
  market: MarketAccess;
  getConfig?: () => Promise<SentinelConfig>;
  load?: () => Promise<ArmedRecipe[]>;
  save?: (items: ArmedRecipe[]) => Promise<void>;
  now?: () => number;
}

export interface RecipeEvent {
  at: number;
  recipeId: string;
  action: "fired" | "skipped" | "disarmed";
  reason: string;
  status?: SubmitResult["status"];
}

const MIN_REFIRE_MS = 60_000;

/**
 * Item 12. Armed recipes fire on actionable radar alerts, with at-fire-time checks:
 *  - lead_bps ≤ max_lead_bps (fail closed if non-finite),
 *  - quote age ≤ maxQuoteAgeS — otherwise the recipe AUTO-DISARMS,
 *  - cheapest route (CLOB vs AMM vs path_find) within slippage, gap > spread + fees,
 *  - LastLedgerSequence refreshed from the current ledger at signing time (see signAndSubmit).
 * Execution always goes through the gateway. Arming/disarming-by-hand is operator-only (CLI/SQL).
 */
export class RecipesOrgan extends Organ {
  readonly id = "recipes";
  readonly name = "Armed recipes";
  readonly description = "Pre-authorised swap/ladder recipes that fire on actionable signals and auto-disarm on stale quotes.";
  readonly requires = ["radar"];

  private events: RecipeEvent[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private lastQuoteAgeS: number | null = null;

  constructor(private deps: RecipeDeps, hub?: Hub) {
    super(hub);
  }

  private now() {
    return (this.deps.now ?? Date.now)();
  }
  private cfg() {
    return (this.deps.getConfig ?? getConfig)();
  }
  private load() {
    return (this.deps.load ?? getRecipes)();
  }
  private save(items: ArmedRecipe[]) {
    return (this.deps.save ?? saveRecipes)(items);
  }

  protected onStart() {
    this.subscribe<AlertEvent>("alert", (a) => this.handleAlert(a));
    this.every("watch", 5_000, () => this.sweep());
  }

  private log(e: Omit<RecipeEvent, "at">) {
    this.events.unshift({ ...e, at: this.now() });
    this.events.length = Math.min(this.events.length, 20);
  }

  private async disarm(items: ArmedRecipe[], id: string, reason: string) {
    const next = items.map((r) => (r.id === id ? { ...r, armed: false, disarmedReason: reason } : r));
    await this.save(next);
    this.log({ recipeId: id, action: "disarmed", reason });
    this.hub.notify({ kind: "recipe", severity: "warn", title: `Recipe ${id} auto-disarmed`, body: reason });
    return next;
  }

  /** Age of the live DEX quote: radar snapshot if present, else a fresh book fetch; unknown → Infinity. */
  private async quoteAgeS(): Promise<number> {
    const radar = this.hub.getState<{ dex?: { ts?: number } | null }>("radar");
    if (radar?.dex?.ts) return Math.max(0, (this.now() - radar.dex.ts) / 1000);
    try {
      const b = await this.deps.market.bookTop();
      return b.mid === null ? Infinity : Math.max(0, (this.now() - b.fetchedAt) / 1000);
    } catch {
      return Infinity;
    }
  }

  /** Periodic watchdog: expiry + stale-quote auto-disarm, then publish the read-only snapshot. */
  async sweep(): Promise<void> {
    let items = await this.load();
    if (items.some((r) => r.armed)) {
      const age = await this.quoteAgeS();
      this.lastQuoteAgeS = Number.isFinite(age) ? age : null;
      for (const r of items.filter((x) => x.armed)) {
        if (r.expiresAt && Date.parse(r.expiresAt) <= this.now()) {
          items = await this.disarm(items, r.id, "expired");
        } else if (!(age <= r.maxQuoteAgeS)) {
          items = await this.disarm(items, r.id, `quote age ${Number.isFinite(age) ? age.toFixed(1) + "s" : "unknown"} > ${r.maxQuoteAgeS}s`);
        }
      }
    } else {
      this.lastQuoteAgeS = null;
    }
    this.publish(items);
  }

  handleAlert(a: AlertEvent): Promise<void> {
    const run = this.queue.then(() => this.process(a));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async process(a: AlertEvent): Promise<void> {
    if (a.actionable !== true || a.simulated === true || !a.signal) return;
    let items = await this.load();
    const armed = items.filter((r) => r.armed);
    if (!armed.length) return;
    const conf = await this.cfg();
    const signal = a.signal;
    const side = sideFromDirection(signal.direction);

    for (const r of armed) {
      const skip = (reason: string) => this.log({ recipeId: r.id, action: "skipped", reason });
      const t = this.now();

      if (r.sides !== "both" && r.sides !== side) { skip(`side ${side} not in ${r.sides}`); continue; }
      if (r.expiresAt && Date.parse(r.expiresAt) <= t) { items = await this.disarm(items, r.id, "expired"); continue; }
      if (r.network !== this.deps.market.network) { skip(`network ${r.network} != market ${this.deps.market.network}`); continue; }
      if (r.lastFiredAt && t - Date.parse(r.lastFiredAt) < MIN_REFIRE_MS) { skip("re-fire guard (60s)"); continue; }
      if (!Number.isFinite(signal.leadBps) || signal.leadBps > r.maxLeadBps) {
        skip(`lead ${signal.leadBps}bps > max_lead_bps ${r.maxLeadBps}`);
        continue;
      }
      const age = ageAtFire(signal.quoteAgeS, a.ts, t);
      if (!(age <= r.maxQuoteAgeS)) {
        items = await this.disarm(items, r.id, `quote age at fire ${age.toFixed(1)}s > ${r.maxQuoteAgeS}s`);
        continue;
      }

      let prep;
      try {
        prep = await prepareFire(this.deps.market, conf, { side, kind: r.kind, xrp: r.xrp, rungs: r.rungs, slippageBps: r.slippageBps, signal });
      } catch (e) {
        skip(`pre-fire check error: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      if (!prep.ok) { skip(prep.reason); continue; }

      const intent: TradeIntent = {
        id: `recipe-${r.id}-${a.id}-${t}`,
        recipe: r.kind,
        network: r.network,
        side,
        xrp: r.xrp,
        rungs: r.kind === "ladder" ? r.rungs : undefined,
        slippageBps: r.slippageBps,
        quoteAgeS: age,
        freeReserveAfterXrp: prep.freeReserveAfterXrp as number,
        origin: "recipe",
        signalActionable: true,
        confirmMainnet: r.confirmMainnet === true,
      };
      const res = await this.deps.gateway.submit(intent);
      this.log({ recipeId: r.id, action: "fired", reason: prep.summary ?? "ok", status: res.status });
      items = items.map((x) => (x.id === r.id ? { ...x, lastFiredAt: new Date(t).toISOString() } : x));
      if (r.oneShot && res.status !== "blocked") {
        items = items.map((x) => (x.id === r.id ? { ...x, armed: false, disarmedReason: "one-shot fired" } : x));
      }
      await this.save(items);
      if (res.status === "executed" || res.status === "failed") {
        this.hub.notify({
          kind: "recipe",
          severity: res.status === "failed" ? "critical" : "info",
          title: `Recipe ${r.name} ${res.status}`,
          body: res.detail,
        });
      }
    }
    this.publish(items);
  }

  private publish(items: ArmedRecipe[]) {
    this.hub.setState("recipes", {
      items: items.map((r) => ({
        id: r.id,
        name: r.name,
        armed: r.armed,
        kind: r.kind,
        sides: r.sides,
        network: r.network,
        xrp: r.xrp,
        rungs: r.rungs,
        maxLeadBps: r.maxLeadBps,
        maxQuoteAgeS: r.maxQuoteAgeS,
        oneShot: r.oneShot,
        expiresAt: r.expiresAt ?? null,
        disarmedReason: r.disarmedReason ?? null,
        lastFiredAt: r.lastFiredAt ?? null,
      })),
      quoteAgeS: this.lastQuoteAgeS,
      events: this.events,
      updatedAt: this.now(),
    });
  }
}
