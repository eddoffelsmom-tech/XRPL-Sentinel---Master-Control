import { appendAudit, tradeUsage } from "./store";
import { evaluate, parseLimits, type RiskDecision, type TradeIntent } from "./risk";
import { getSetting } from "./settings";
import { DryRunSigner, type Signer } from "./signers";
import { logger } from "./log";

const log = logger("gateway");

export type GatewayStatus = "blocked" | "simulated" | "executed" | "failed";

export interface GatewayResult {
  status: GatewayStatus;
  decision: RiskDecision;
  auditId: number;
  detail: string;
  txHash?: string;
}

/**
 * ExecutionGateway — the single choke point for anything that could move funds.
 *
 *   intent ─▶ kill switch ─▶ RiskLedger.evaluate (caps, staleness, reserve,
 *             slippage, mainnet confirm, edge gate) ─▶ Signer ─▶ audit log
 *
 * Invariants (enforced by tests/invariants.test.ts):
 *  - Only this class calls `Signer.execute`.
 *  - Nothing under src/app/** imports this module or signers.ts — the web layer
 *    cannot sign or submit.
 *  - Every outcome (blocked included) is appended to the immutable audit log.
 *  - Submissions are serialized so two concurrent intents cannot both pass the same cap.
 */
export class ExecutionGateway {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly signer: Signer = new DryRunSigner()) {}

  /** Read-only: what would happen right now? Does not write the audit log. */
  async preflight(intent: TradeIntent): Promise<RiskDecision> {
    const [limitsRaw, kill, usage] = await Promise.all([
      getSetting("limits"),
      getSetting("kill_switch", true),
      tradeUsage(),
    ]);
    return evaluate(
      intent,
      {
        killSwitch: kill.engaged,
        ...usage,
        mainnetEnabledByOperator: process.env.SENTINEL_ALLOW_MAINNET === "1",
      },
      parseLimits(limitsRaw),
    );
  }

  submit(intent: TradeIntent): Promise<GatewayResult> {
    const run = this.chain.then(() => this.submitLocked(intent));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async submitLocked(intent: TradeIntent): Promise<GatewayResult> {
    let decision: RiskDecision;
    try {
      decision = await this.preflight(intent);
    } catch (e) {
      // Fail CLOSED: if we cannot evaluate risk, we do not trade.
      decision = { allow: false, reasons: ["risk_evaluation_error"], checks: [] };
      log.error(`risk evaluation failed: ${String(e)}`);
    }
    if (!decision.allow) {
      const row = await appendAudit({ event: "blocked", network: intent.network, xrp: 0, intent, decision });
      return { status: "blocked", decision, auditId: row.id, detail: decision.reasons.join("; ") };
    }
    try {
      const res = await this.signer.execute(intent);
      const event = this.signer.live ? "executed" : "simulated";
      const row = await appendAudit({
        event,
        network: intent.network,
        xrp: intent.xrp,
        intent,
        decision: { ...decision, signer: this.signer.kind, detail: res.detail, txHash: res.txHash },
      });
      return { status: event, decision, auditId: row.id, detail: res.detail, txHash: res.txHash };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const row = await appendAudit({ event: "failed", network: intent.network, xrp: 0, intent, decision: { ...decision, error: msg } });
      return { status: "failed", decision, auditId: row.id, detail: msg };
    }
  }
}

const g = globalThis as typeof globalThis & { __sentinelGateway?: ExecutionGateway };
export function getGateway(): ExecutionGateway {
  return (g.__sentinelGateway ??= new ExecutionGateway());
}
