import { ensureAuditTrigger } from "./audit";
import { getGateway } from "./gateway";
import { getHub } from "./hub";
import { logger } from "./logger";
import { createXrplMarket } from "./market";
import { AutoTradeOrgan } from "./organs/autotrade";
import { RecipesOrgan } from "./organs/recipes";
import { Organ } from "./organ";
import { getConfig } from "./settings";
import { createSignerFromEnv, getSigner, setSigner } from "./signers";
import { HotWalletSigner } from "./signers/hot-wallet";
import { db } from "@/db";
import { sentinelAlerts } from "@/db/schema";
import type { MarketAccess } from "./xrpl-types";

const log = logger("bootstrap");
const g = globalThis as typeof globalThis & { __sentinelStarted?: Promise<Organ[]> };

/** Imported ONLY by instrumentation.ts — keeps gateway/signers/xrpl out of every route bundle. */
export function startSentinel(): Promise<Organ[]> {
  return (g.__sentinelStarted ??= doStart());
}

async function doStart(): Promise<Organ[]> {
  const hub = getHub();
  hub.persistAlert = async (e) => {
    await db.insert(sentinelAlerts).values({
      kind: e.kind,
      severity: e.severity,
      title: e.title,
      body: e.body ?? null,
      actionable: e.actionable === true,
      simulated: e.simulated === true,
      data: (e.signal ?? null) as never,
    });
  };

  try {
    await ensureAuditTrigger();
  } catch (e) {
    log.error("could not install audit immutability trigger (is the schema pushed?)", { error: String(e) });
  }

  setSigner(await createSignerFromEnv());
  const signer = getSigner();
  const conf = await getConfig();

  // Read-only market view: the hot wallet's own market, or a keyless one for dry-run.
  let market: MarketAccess;
  if (signer instanceof HotWalletSigner) {
    market = signer.market;
  } else {
    const network = conf.autotrade.network;
    market = createXrplMarket({
      network,
      address: process.env.SENTINEL_WATCH_ADDRESS ?? null,
      quote: { currency: conf.execution.quote.currency, issuer: conf.execution.quote.issuers[network] },
      assumedFreeXrp: conf.execution.dryRunAssumedFreeXrp,
    }).market;
  }

  const gateway = getGateway();
  const organs: Organ[] = [
    new AutoTradeOrgan({ gateway, market, signerKind: signer.kind, signerLive: signer.live }, hub),
    new RecipesOrgan({ gateway, market }, hub),
  ];
  for (const o of organs) await o.start();
  log.info("sentinel started", { signer: signer.kind, live: signer.live, network: market.network, organs: organs.map((o) => o.id) });
  return organs;
}
