import type { ExecutionGateway } from "../gateway";
import type { Hub } from "../hub";
import { ageAtFire, prepareFire, sideFromDirection } from "../fire";
import { engageKill, type KillState } from "../killswitch";
import { Organ } from "../organ";
import { getConfig, type SentinelConfig } from "../settings";
import type { AlertEvent, SubmitResult, TradeIntent } from "../types";
import type { MarketAccess } from "../xrpl-types";

export interface AutoTradeDeps {
  gateway: Pick<ExecutionGateway, "submit" | "panicCancel">;
  market: MarketAccess;
  getConfig?: () => Promise<SentinelConfig>;
  now?: () => number;
  /** Injected for tests; defaults to the real kill switch. */
  engage?: (reason: string, by: string) => Promise<unknown>;
  signerKind?: string;
  signerLive?: boolean;
}

export interface Decision {
  at: number;
  alertId: number;
  action: "ignored" | "skipped" | "submitted";
  reason: string;
  status?: SubmitResult["status"];
  txHash?: string;
}

/**
 * Item 4. Reacts ONLY to radar alerts with `actionable === true` (live, non-simulated, with a
 * signal), re-measures everything at fire time, and goes through `getGateway().submit()` — it never
 * touches a Signer. Default config is `enabled: false`.
 */
export class AutoTradeOrgan extends Organ {
  readonly id = "autotrade";
  readonly name = "Auto-trade";
  readonly description = "Turns actionable radar alerts into gateway-vetted trade intents (gap > spread + fees).";
  readonly requires = ["radar"];

  private decisions: Decision[] = [];
  private counts = { ignored: 0, skipped: 0, submitted: 0 };
  private lastAttemptAt = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private lastPanic: { at: number; detail: string } | null = null;

  constructor(private deps: AutoTradeDeps, hub?: Hub) {
    super(hub);
  }

  private get cfg() {
    return this.deps.getConfig ?? getConfig;
  }
  private now() {
    return (this.deps.now ?? Date.now)();
  }

  protected onStart() {
    this.subscribe<AlertEvent>("alert", (a) => this.handleAlert(a).then(() => undefined));
    this.subscribe<KillState>("kill", (k) => this.onKill(k));
    this.every("status", 10_000, () => this.publish());
  }

  /** Engage the kill switch; the 'kill' subscription then cancels all open offers (if configured). */
  panic(reason: string): Promise<unknown> {
    return (this.deps.engage ?? engageKill)(reason, "autotrade");
  }

  private async onKill(k: KillState) {
    const conf = await this.cfg();
    if (!conf.autotrade.cancelOnKill) return;
    const r = await this.deps.gateway.panicCancel(`kill switch engaged (${k.reason ?? "no reason"})`);
    this.lastPanic = { at: this.now(), detail: `${r.status}: ${r.detail}` };
    this.publish().catch(() => undefined);
  }

  /** Serialized so two alerts can never race into two live orders. */
  handleAlert(a: AlertEvent): Promise<Decision> {
    const run = this.queue.then(() => this.process(a));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private record(d: Omit<Decision, "at">): Decision {
    const full = { ...d, at: this.now() };
    this.counts[d.action]++;
    this.decisions.unshift(full);
    this.decisions.length = Math.min(this.decisions.length, 15);
    this.publish().catch(() => undefined);
    return full;
  }

  private async process(a: AlertEvent): Promise<Decision> {
    const id = a.id;
    // 1. Radar gate. Simulated data is never actionable.
    if (a.actionable !== true || a.simulated === true || !a.signal) {
      return this.record({ alertId: id, action: "ignored", reason: "not actionable" });
    }
    const conf = await this.cfg();
    const at = conf.autotrade;
    if (!at.enabled) return this.record({ alertId: id, action: "skipped", reason: "autotrade disabled" });
    if (at.network !== this.deps.market.network) {
      return this.record({ alertId: id, action: "skipped", reason: `config network ${at.network} != market ${this.deps.market.network}` });
    }
    const t = this.now();
    if (t - this.lastAttemptAt < at.cooldownS * 1000) {
      return this.record({ alertId: id, action: "skipped", reason: `cooldown (${at.cooldownS}s)` });
    }

    const side = sideFromDirection(a.signal.direction);
    let prep;
    try {
      prep = await prepareFire(this.deps.market, conf, {
        side,
        kind: at.recipe,
        xrp: at.xrp,
        rungs: at.rungs,
        slippageBps: at.slippageBps,
        signal: a.signal,
      });
    } catch (e) {
      return this.record({ alertId: id, action: "skipped", reason: `pre-fire check error: ${e instanceof Error ? e.message : String(e)}` });
    }
    if (!prep.ok) return this.record({ alertId: id, action: "skipped", reason: prep.reason });

    const intent: TradeIntent = {
      id: `auto-${id}-${t}`,
      recipe: at.recipe,
      network: at.network,
      side,
      xrp: at.xrp,
      rungs: at.recipe === "ladder" ? at.rungs : undefined,
      slippageBps: at.slippageBps,
      quoteAgeS: ageAtFire(a.signal.quoteAgeS, a.ts, t),
      freeReserveAfterXrp: prep.freeReserveAfterXrp as number,
      origin: "radar",
      signalActionable: true,
      confirmMainnet: at.confirmMainnet,
    };
    this.lastAttemptAt = t;
    const res = await this.deps.gateway.submit(intent);
    if (res.status === "executed" || res.status === "failed") {
      this.hub.notify({
        kind: "autotrade",
        severity: res.status === "failed" ? "critical" : "info",
        title: `Auto-trade ${res.status}: ${side} ${at.xrp} XRP`,
        body: res.detail,
      });
    }
    return this.record({
      alertId: id,
      action: "submitted",
      reason: prep.summary ?? "ok",
      status: res.status,
      txHash: res.txHash,
    });
  }

  async publish(): Promise<void> {
    const conf = await this.cfg();
    this.hub.setState("autotrade", {
      enabled: conf.autotrade.enabled,
      network: conf.autotrade.network,
      recipe: conf.autotrade.recipe,
      xrp: conf.autotrade.xrp,
      signer: { kind: this.deps.signerKind ?? "unknown", live: this.deps.signerLive ?? false },
      counts: this.counts,
      decisions: this.decisions,
      lastPanic: this.lastPanic,
      updatedAt: this.now(),
    });
  }
}
