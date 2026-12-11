// ExecutionGateway — the ONLY caller of Signer.execute.
// Order: kill switch → risk → (audit attempt for live signers) → signer → audit. Serialized. Fails closed.
import { and, gt, sql } from "drizzle-orm";
import { db } from "@/db";
import { sentinelTradeLog } from "@/db/schema";
import { logger } from "./logger";
import { evaluate, type RiskDecision, type RiskLimits, type RiskUsage, type TradeIntent } from "./risk";
import { getSettings } from "./settings";
import { DryRunSigner, type Signer } from "./signers";
import { isEngaged } from "./killswitch";

const log = logger("gateway");

export interface SubmitResult {
  status: "blocked" | "simulated" | "executed" | "failed";
  decision: RiskDecision;
  auditId: number | null;
  detail: string;
  txHash?: string;
}

type Phase = "blocked" | "attempt" | "simulated" | "executed" | "failed";

export class ExecutionGateway {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly signer: Signer = new DryRunSigner()) {}

  private async limits(): Promise<RiskLimits> {
    const s = await getSettings();
    return { ...s.limits, makerModeEnabled: s.maker.enabled };
  }

  private async usage(): Promise<RiskUsage> {
    const sim = !this.signer.live;
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const day = await db
      .select({
        xrp: sql<number>`coalesce(sum((${sentinelTradeLog.intent}->>'xrp')::float8), 0)`,
        n: sql<number>`count(*)::int`,
      })
      .from(sentinelTradeLog)
      .where(
        and(
          sql`${sentinelTradeLog.phase} in ('simulated','executed')`,
          sql`${sentinelTradeLog.origin} <> 'maker'`,
          sql`${sentinelTradeLog.simulated} = ${sim}`,
          gt(sentinelTradeLog.ts, dayStart),
        ),
      );
    const hour = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(sentinelTradeLog)
      .where(
        and(
          sql`${sentinelTradeLog.phase} in ('simulated','executed')`,
          sql`${sentinelTradeLog.origin} = 'maker'`,
          sql`${sentinelTradeLog.simulated} = ${sim}`,
          gt(sentinelTradeLog.ts, new Date(Date.now() - 3600_000)),
        ),
      );
    return { dayXrp: Number(day[0]?.xrp ?? 0), dayTrades: Number(day[0]?.n ?? 0), makerQuotesLastHour: Number(hour[0]?.n ?? 0) };
  }

  /** Read-only: what would risk say right now? Writes nothing. */
  async preflight(intent: TradeIntent): Promise<RiskDecision> {
    try {
      return evaluate(intent, await this.usage(), await this.limits());
    } catch (e) {
      log.error("preflight failed (fail closed)", e);
      return { allow: false, reasons: ["risk evaluation unavailable (fail closed)"], checks: [] };
    }
  }

  submit(intent: TradeIntent): Promise<SubmitResult> {
    const run = this.chain.then(() => this.doSubmit(intent));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async audit(intent: TradeIntent, phase: Phase, decision: RiskDecision, detail: string, txHash?: string): Promise<number | null> {
    const rows = await db
      .insert(sentinelTradeLog)
      .values({
        intentId: intent.id,
        origin: intent.origin,
        network: intent.network,
        phase,
        simulated: !this.signer.live,
        intent: intent as unknown as Record<string, unknown>,
        decision: decision as unknown as Record<string, unknown>,
        detail,
        txHash: txHash ?? null,
      })
      .returning({ id: sentinelTradeLog.id });
    return rows[0]?.id ?? null;
  }

  private async safeAudit(...args: Parameters<ExecutionGateway["audit"]>): Promise<number | null> {
    try {
      return await this.audit(...args);
    } catch (e) {
      log.error("audit write failed", e);
      return null;
    }
  }

  private async doSubmit(intent: TradeIntent): Promise<SubmitResult> {
    let decision: RiskDecision;
    try {
      if (await isEngaged()) {
        decision = { allow: false, reasons: ["kill switch engaged"], checks: [{ name: "kill_switch", ok: false, detail: "engaged" }] };
      } else {
        decision = evaluate(intent, await this.usage(), await this.limits());
      }
    } catch (e) {
      log.error("risk stage failed (fail closed)", e);
      decision = { allow: false, reasons: ["risk stage error (fail closed)"], checks: [] };
    }

    if (!decision.allow) {
      const detail = `blocked: ${decision.reasons.join("; ")}`;
      return { status: "blocked", decision, auditId: await this.safeAudit(intent, "blocked", decision, detail), detail };
    }

    // Live signers: the audit record must exist BEFORE anything is signed.
    if (this.signer.live) {
      try {
        await this.audit(intent, "attempt", decision, "attempt");
      } catch (e) {
        log.error("pre-trade audit failed; refusing to execute", e);
        return { status: "failed", decision, auditId: null, detail: "audit unavailable (fail closed)" };
      }
    }

    try {
      const out = await this.signer.execute(intent);
      const phase: Phase = this.signer.live ? "executed" : "simulated";
      const auditId = await this.safeAudit(intent, phase, decision, out.detail, out.txHash);
      return { status: this.signer.live ? "executed" : "simulated", decision, auditId, detail: out.detail, txHash: out.txHash };
    } catch (e) {
      const detail = `signer error: ${e instanceof Error ? e.message : "unknown"}`;
      return { status: "failed", decision, auditId: await this.safeAudit(intent, "failed", decision, detail), detail };
    }
  }
}

const g = globalThis as typeof globalThis & { __sentinelGateway?: ExecutionGateway };
export function getGateway(): ExecutionGateway {
  return (g.__sentinelGateway ??= new ExecutionGateway());
}
