// Snapshot contracts published through hub.setState and served by /api/state. Type-only (safe for client import).
import type { PortfolioAggregate, AccountSnapshot } from "./portfolio-math";
import type { WalkForwardResult } from "./maker-math";
import type { Network } from "./xrpl-utils";

export interface RadarSnapshot {
  ts: number;
  network: Network;
  pair: string;
  cex: { price: number; source: string; ts: number } | null;
  dex: {
    bid: number | null;
    ask: number | null;
    mid: number | null;
    spreadBps: number | null;
    bidSizeXrp: number | null;
    askSizeXrp: number | null;
    ledgerIndex: number | null;
    ts: number;
  } | null;
  history: { ts: number; mid: number }[];
  errors: string[];
}

export type FeedStatus = "ok" | "unreachable" | "frozen" | "ledger_stalled" | "quiet";

export interface WatchdogSnapshot {
  ts: number;
  feed: { status: FeedStatus; detail: string; radarAgeS: number | null; ledgerAgeS: number | null; midUnchangedS: number | null };
  db: { ok: boolean };
  organs: { id: string; running: boolean; restarts: number; lastBeatAgeS: number | null; lastError: string | null; stale: boolean }[];
  lastPruneTs: number | null;
}

export interface PortfolioSnapshot {
  ts: number;
  xrpUsd: number | null;
  accounts: AccountSnapshot[];
  aggregate: PortfolioAggregate;
}

export interface MakerQuote {
  id: string;
  side: "buy" | "sell";
  price: number;
  xrp: number;
  placedTs: number;
  expiresTs: number;
  bookTs: number;
  live: boolean;
}

export interface MakerSnapshot {
  ts: number;
  /** Everything the maker reports is paper data in this build. Never actionable. */
  simulated: true;
  actionable: false;
  pair: string;
  state: "off" | "quoting" | "paused";
  mode: "explicit" | "gate" | "none";
  reasons: string[];
  params: { halfSpreadBps: number | null; volBps: number | null; skewBps: number | null };
  book: { bid: number; ask: number; mid: number; spreadBps: number | null } | null;
  quotes: { bid: MakerQuote | null; ask: MakerQuote | null };
  inventory: { xrp: number; quote: number; startXrp: number; startQuote: number; netXrp: number; equityQuote: number; holdEquityQuote: number } | null;
  stats: {
    fills: number;
    buys: number;
    sells: number;
    roundTrips: number;
    winningTrips: number;
    realizedPnlQuote: number;
    feesQuote: number;
    openLotXrp: number;
    /** maker equity − hold equity, marked to the latest mid */
    deltaVsHoldQuote: number;
  };
  walkForward: WalkForwardResult | null;
  quoteBudget: { lastHour: number; max: number };
  lastBlock: { ts: number; reasons: string[] } | null;
  resumeAt: number | null;
}
