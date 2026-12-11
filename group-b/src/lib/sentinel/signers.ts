// The ONLY place key material may ever live. This build ships a dry-run signer only:
// there is no hot-wallet or Xaman implementation (Group A). Only gateway.ts may call execute().
import type { TradeIntent } from "./risk";

export interface Signer {
  kind: "dry_run" | "hot_wallet" | "xaman";
  live: boolean;
  execute(intent: TradeIntent): Promise<{ txHash?: string; detail: string }>;
}

export class DryRunSigner implements Signer {
  readonly kind = "dry_run" as const;
  readonly live = false;
  async execute(intent: TradeIntent): Promise<{ txHash?: string; detail: string }> {
    const px = intent.limitPrice !== undefined ? ` @ ${intent.limitPrice}` : "";
    return { detail: `DRY RUN ${intent.side} ${intent.xrp} XRP${px} on ${intent.network} (nothing signed)` };
  }
}
