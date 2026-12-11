import { appendAudit, dailyUsage, type AuditEntry } from "./audit";
import { engageKill, killState, type KillState } from "./killswitch";
import { logger } from "./logger";
import { redactString } from "./redact";
import { evaluate } from "./risk";
import { getConfig } from "./settings";
import { getSigner, type Signer } from "./signers";
import type { RiskDecision, RiskLimits, RiskUsage, SubmitResult, TradeIntent } from "./types";

const log = logger("gateway");

export interface GatewayDeps {
  signer: () => Signer;
  kill: () => Promise<KillState>;
  limits: () => Promise<RiskLimits>;
  usage: () => Promise<RiskUsage>;
  audit: (e: AuditEntry) => Promise<number>;
  engageKill: (reason: string, by: string) => Promise<unknown>;
}

const NO_DECISION: RiskDecision = { allow: false, reasons: [], checks: [] };

function describe(e: unknown): string {
  return redactString(e instanceof Error ? e.message : String(e));
}

/**
 * LOCKED contract (HANDOFF §2) — the ONLY caller of Signer.execute / Signer.cancelAll.
 * Order: kill → risk → signer → audit. Serialized (one in flight). Fails closed.
 */
export class ExecutionGateway {
  private chain: Promise<unknown> = Promise.resolve();
  private seen = new Set<string>();

  constructor(private deps: GatewayDeps) {}

  /** Read-only: kill + risk, no signer, no audit. */
  async preflight(intent: TradeIntent): Promise<RiskDecision> {
    try {
      const kill = await this.deps.kill();
      const [limits, usage] = await Promise.all([this.deps.limits(), this.deps.usage()]);
      const d = evaluate(intent, usage, limits);
      d.checks.unshift({ name: "kill_switch", ok: !kill.engaged, detail: kill.engaged ? `engaged: ${kill.reason}` : "clear" });
      if (kill.engaged) {
        d.allow = false;
        d.reasons.unshift(`kill_switch: engaged: ${kill.reason}`);
      }
      return d;
    } catch (e) {
      return { allow: false, reasons: [`preflight error (fail-closed): ${describe(e)}`], checks: [] };
    }
  }

  submit(intent: TradeIntent): Promise<SubmitResult> {
    const run = this.chain.then(() => this.doSubmit(intent));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async doSubmit(intent: TradeIntent): Promise<SubmitResult> {
    const block = async (decision: RiskDecision, detail: string): Promise<SubmitResult> => {
      let auditId: number | null = null;
      try {
        auditId = await this.deps.audit({ intent, status: "blocked", reasons: decision.reasons, detail, payload: { checks: decision.checks } });
      } catch (e) {
        log.error("audit write failed for blocked intent", { error: describe(e) });
      }
      return { status: "blocked", decision, auditId, detail };
    };

    if (this.seen.has(intent.id)) {
      return block({ ...NO_DECISION, reasons: ["duplicate intent id"] }, "duplicate intent id (idempotency)");
    }
    this.seen.add(intent.id);
    if (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value as string);

    let decision: RiskDecision;
    try {
      decision = await this.preflight(intent);
    } catch (e) {
      return block({ ...NO_DECISION, reasons: [describe(e)] }, "gateway error (fail-closed)");
    }
    if (!decision.allow) return block(decision, `blocked: ${decision.reasons.join("; ")}`);

    const signer = this.deps.signer();
    let status: "simulated" | "executed" | "failed";
    let detail: string;
    let txHash: string | undefined;
    try {
      const r = await signer.execute(intent);
      status = signer.live ? "executed" : "simulated";
      detail = r.detail;
      txHash = r.txHash;
    } catch (e) {
      status = "failed";
      detail = describe(e);
    }

    return this.record(intent, decision, status, detail, txHash);
  }

  private async record(
    intent: TradeIntent,
    decision: RiskDecision,
    status: "simulated" | "executed" | "failed",
    detail: string,
    txHash?: string,
  ): Promise<SubmitResult> {
    try {
      const auditId = await this.deps.audit({ intent, status, reasons: [], detail, txHash, payload: { checks: decision.checks } });
      return { status, decision, auditId, detail, txHash };
    } catch (e) {
      // A live action happened (or was attempted) that we could not record: stop everything.
      log.error("AUDIT WRITE FAILED after signer call; engaging kill switch", { error: describe(e) });
      await this.deps.engageKill("audit write failed after signer call", "gateway").catch(() => undefined);
      return { status, decision, auditId: null, detail: `${detail} [AUDIT FAILED — kill switch engaged]`, txHash };
    }
  }

  /**
   * Risk-REDUCING: cancel every open offer. Intentionally allowed while the kill switch is engaged
   * (that is when you most want it) — it can only remove resting orders, never add exposure.
   */
  panicCancel(reason: string): Promise<{ status: "simulated" | "executed" | "failed"; cancelled: number; detail: string; auditId: number | null }> {
    const run = this.chain.then(async () => {
      const signer = this.deps.signer();
      const intent = { id: `panic-${Date.now()}`, origin: "manual" as const, recipe: "cancel_all" as never, network: "n/a" as never };
      let status: "simulated" | "executed" | "failed" = signer.live ? "executed" : "simulated";
      let cancelled = 0;
      let detail: string;
      let txHash: string | undefined;
      try {
        if (!signer.cancelAll) {
          detail = `signer ${signer.kind} does not support cancelAll`;
        } else {
          const r = await signer.cancelAll();
          cancelled = r.cancelled;
          detail = `${reason}: ${r.detail}`;
          txHash = r.txHash;
        }
      } catch (e) {
        status = "failed";
        detail = `${reason}: ${describe(e)}`;
      }
      let auditId: number | null = null;
      try {
        auditId = await this.deps.audit({ intent, status, reasons: [reason], detail, txHash, payload: { cancelled } });
      } catch (e) {
        log.error("audit write failed for panic cancel", { error: describe(e) });
      }
      return { status, cancelled, detail, auditId };
    });
    this.chain = run.catch(() => undefined);
    return run;
  }
}

const g = globalThis as typeof globalThis & { __sentinelGateway?: ExecutionGateway };

export function getGateway(): ExecutionGateway {
  return (g.__sentinelGateway ??= new ExecutionGateway({
    signer: getSigner,
    kill: killState,
    limits: async () => ({ ...(await getConfig()).limits, allowMainnet: process.env.SENTINEL_ALLOW_MAINNET === "1" }),
    usage: dailyUsage,
    audit: appendAudit,
    engageKill,
  }));
}
