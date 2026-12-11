import { logger } from "./logger";
import type { TradeIntent } from "./types";

/**
 * LOCKED contract (HANDOFF §2) — the ONLY place key material may live.
 * `cancelAll` is an additive, risk-reducing capability (panic-cancel); only the gateway calls it.
 */
export interface Signer {
  kind: "dry_run" | "hot_wallet" | "xaman";
  live: boolean;
  execute(intent: TradeIntent): Promise<{ txHash?: string; detail: string }>;
  cancelAll?(): Promise<{ cancelled: number; detail: string; txHash?: string }>;
}

export class DryRunSigner implements Signer {
  readonly kind = "dry_run" as const;
  readonly live = false;
  async execute(intent: TradeIntent) {
    return {
      detail: `[dry-run] would ${intent.side} ${intent.xrp} XRP via ${intent.recipe}${
        intent.recipe === "ladder" ? ` (${intent.rungs} rungs)` : ""
      } on ${intent.network}, max slippage ${intent.slippageBps}bps`,
    };
  }
  async cancelAll() {
    return { cancelled: 0, detail: "[dry-run] no live offers to cancel" };
  }
}

const g = globalThis as typeof globalThis & { __sentinelSigner?: Signer };

/** Set once at bootstrap. Anything that goes wrong constructing a live signer falls back to DRY-RUN. */
export function setSigner(s: Signer): void {
  g.__sentinelSigner = s;
}

export function getSigner(): Signer {
  return (g.__sentinelSigner ??= new DryRunSigner());
}

export async function createSignerFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<Signer> {
  const log = logger("signers");
  if (env.SENTINEL_SIGNER !== "hot_wallet") return new DryRunSigner();
  try {
    const { createHotWalletSigner } = await import("./signers/hot-wallet");
    return await createHotWalletSigner(env);
  } catch (e) {
    log.error("hot wallet signer unavailable; falling back to DRY-RUN", { error: e instanceof Error ? e.message : String(e) });
    return new DryRunSigner();
  }
}
