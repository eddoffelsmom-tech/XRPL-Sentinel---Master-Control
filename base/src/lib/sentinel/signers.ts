import type { TradeIntent } from "./risk";

/**
 * Signer — the ONLY abstraction that may ever hold key material. It is
 * deliberately tiny so ExecutionGateway can be reasoned about in one screen.
 *
 * This pass ships only the DryRunSigner (no keys, no network). Real signers
 * (xrpl.js hot wallet, Xaman payload) are Items 3/4 and must implement this
 * interface; keys come from the OS keyring / env at construction time and are
 * NEVER written to settings, logs, or the audit trail.
 */
export interface SignResult {
  txHash?: string;
  detail: string;
}

export interface Signer {
  readonly kind: "dry_run" | "hot_wallet" | "xaman";
  /** True only for signers that put real transactions on a ledger. */
  readonly live: boolean;
  execute(intent: TradeIntent): Promise<SignResult>;
}

export class DryRunSigner implements Signer {
  readonly kind = "dry_run" as const;
  readonly live = false;
  async execute(intent: TradeIntent): Promise<SignResult> {
    return {
      detail: `DRY RUN — would ${intent.side} ${intent.xrp} XRP via ${intent.recipe}${
        intent.rungs ? ` (${intent.rungs} rungs)` : ""
      } on ${intent.network}; nothing was signed or submitted.`,
    };
  }
}
