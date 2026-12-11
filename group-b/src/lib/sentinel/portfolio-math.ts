// Pure portfolio math: no I/O, no keys. Input is raw watch-only ledger data.
import { decodeCurrency, isLpCurrency } from "./xrpl-utils";

export type Amount = string | { currency: string; issuer: string; value: string };

export interface RawLine {
  currency: string;
  issuer: string;
  balance: string;
}
export interface RawOffer {
  takerGets: Amount;
  takerPays: Amount;
}
export interface RawAmm {
  lpIssuer: string; // the AMM account
  lpBalance: string; // our LP tokens
  lpTotal: string; // total LP tokens outstanding
  poolAmount: Amount;
  poolAmount2: Amount;
}
export interface RawAccount {
  address: string;
  label: string;
  kind: "watch" | "slot";
  network: string;
  targetRatio: number | null;
  /** null → account not found on ledger (unfunded) */
  balanceDrops: string | null;
  ownerCount: number;
  lines: RawLine[];
  offers: RawOffer[];
  amm: RawAmm[];
  ammLookupFailed?: string[]; // LP issuers whose pool could not be read
  reserveBaseXrp: number;
  reserveIncXrp: number;
}

export interface Prices {
  xrpUsd: number | null;
  stable: { currency: string; issuer: string }[];
}

export interface Holding {
  key: string;
  symbol: string;
  issuer: string | null;
  location: "wallet" | "amm";
  amount: number;
  valueXrp: number | null;
}

export type AccountStatus = "ok" | "unfunded" | "stale" | "error";

export interface AccountSnapshot {
  address: string;
  label: string;
  kind: "watch" | "slot";
  network: string;
  targetRatio: number | null;
  status: AccountStatus;
  error?: string;
  fetchedAt: number | null;
  balanceXrp: number;
  ownerCount: number;
  reserve: { baseXrp: number; ownerXrp: number; lockedXrp: number };
  offerCommittedXrp: number;
  freeXrp: number;
  openOffers: number;
  ammPositions: number;
  liabilityLines: number;
  holdings: Holding[];
  totalXrp: number;
  totalUsd: number | null;
  unpricedCount: number;
}

export interface Totals {
  totalXrp: number;
  totalUsd: number | null;
  lockedReserveXrp: number;
  offerCommittedXrp: number;
  freeXrp: number;
  unpricedCount: number;
  accounts: number;
  complete: boolean;
}

export interface DriftRow {
  address: string;
  label: string;
  targetShare: number;
  actualShare: number;
  driftPct: number; // percentage points, + = overweight
  driftXrp: number; // XRP to move to reach target, + = excess
  reliable: boolean;
}

export interface AssetAllocation {
  key: string;
  symbol: string;
  issuer: string | null;
  amount: number;
  valueXrp: number;
  share: number;
}

export interface PortfolioAggregate {
  blended: Totals;
  slots: Totals;
  watch: Totals;
  byAsset: AssetAllocation[];
  concentration: {
    topAsset: string | null;
    topAssetShare: number;
    hhi: number;
    effectiveAssets: number;
    topAccount: string | null;
    topAccountShare: number;
    warn: boolean;
  };
  drift: DriftRow[];
  driftWarn: boolean;
  missingAccounts: string[];
}

const num = (s: string | number) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};

export function parseAmount(a: Amount): { symbol: string; issuer: string | null; value: number } {
  if (typeof a === "string") return { symbol: "XRP", issuer: null, value: num(a) / 1e6 };
  return { symbol: decodeCurrency(a.currency), issuer: a.issuer, value: num(a.value) };
}

export function valueInXrp(symbol: string, issuer: string | null, amount: number, prices: Prices): number | null {
  if (symbol === "XRP" && issuer === null) return amount;
  const stable = prices.stable.some((s) => decodeCurrency(s.currency) === symbol && s.issuer === issuer);
  if (stable && prices.xrpUsd && prices.xrpUsd > 0) return amount / prices.xrpUsd;
  return null;
}

const key = (symbol: string, issuer: string | null) => (issuer ? `${symbol}:${issuer}` : symbol);

export function buildAccountSnapshot(
  raw: RawAccount,
  prices: Prices,
  opts: { status?: AccountStatus; error?: string; fetchedAt: number | null },
): AccountSnapshot {
  const unfunded = raw.balanceDrops === null;
  const bal = unfunded ? 0 : num(raw.balanceDrops as string) / 1e6;
  const baseXrp = unfunded ? 0 : raw.reserveBaseXrp;
  const ownerXrp = unfunded ? 0 : raw.ownerCount * raw.reserveIncXrp;
  const lockedXrp = Math.min(bal, baseXrp + ownerXrp);
  const offerCommittedXrp = raw.offers.reduce((s, o) => (typeof o.takerGets === "string" ? s + num(o.takerGets) / 1e6 : s), 0);
  const freeXrp = Math.max(0, bal - lockedXrp - offerCommittedXrp);

  const holdings: Holding[] = [];
  const push = (symbol: string, issuer: string | null, location: Holding["location"], amount: number) => {
    holdings.push({ key: key(symbol, issuer), symbol, issuer, location, amount, valueXrp: valueInXrp(symbol, issuer, amount, prices) });
  };
  if (!unfunded) push("XRP", null, "wallet", bal);

  let liabilityLines = 0;
  const ammByIssuer = new Map(raw.amm.map((a) => [a.lpIssuer, a]));
  let unresolvedLp = 0;
  for (const l of raw.lines) {
    const bal2 = num(l.balance);
    if (bal2 < 0) {
      liabilityLines++; // we are the issuer on this line
      continue;
    }
    if (bal2 === 0) continue;
    if (isLpCurrency(l.currency)) {
      const amm = ammByIssuer.get(l.issuer);
      if (!amm) {
        unresolvedLp++;
        holdings.push({ key: `LP:${l.issuer}`, symbol: "AMM-LP", issuer: l.issuer, location: "amm", amount: bal2, valueXrp: null });
        continue;
      }
      const total = num(amm.lpTotal);
      const share = total > 0 ? num(amm.lpBalance) / total : 0;
      for (const side of [amm.poolAmount, amm.poolAmount2]) {
        const p = parseAmount(side);
        push(p.symbol, p.issuer, "amm", p.value * share);
      }
      continue;
    }
    push(decodeCurrency(l.currency), l.issuer, "wallet", bal2);
  }

  const priced = holdings.filter((h) => h.valueXrp !== null);
  const totalXrp = priced.reduce((s, h) => s + (h.valueXrp as number), 0);
  return {
    address: raw.address,
    label: raw.label,
    kind: raw.kind,
    network: raw.network,
    targetRatio: raw.targetRatio,
    status: opts.status ?? (unfunded ? "unfunded" : "ok"),
    error: opts.error,
    fetchedAt: opts.fetchedAt,
    balanceXrp: bal,
    ownerCount: unfunded ? 0 : raw.ownerCount,
    reserve: { baseXrp, ownerXrp, lockedXrp },
    offerCommittedXrp,
    freeXrp,
    openOffers: raw.offers.length,
    ammPositions: raw.amm.length + unresolvedLp,
    liabilityLines,
    holdings,
    totalXrp,
    totalUsd: prices.xrpUsd ? totalXrp * prices.xrpUsd : null,
    unpricedCount: holdings.length - priced.length,
  };
}

export function emptyAccountSnapshot(
  meta: Pick<RawAccount, "address" | "label" | "kind" | "network" | "targetRatio">,
  error: string,
): AccountSnapshot {
  return {
    ...meta,
    status: "error",
    error,
    fetchedAt: null,
    balanceXrp: 0,
    ownerCount: 0,
    reserve: { baseXrp: 0, ownerXrp: 0, lockedXrp: 0 },
    offerCommittedXrp: 0,
    freeXrp: 0,
    openOffers: 0,
    ammPositions: 0,
    liabilityLines: 0,
    holdings: [],
    totalXrp: 0,
    totalUsd: null,
    unpricedCount: 0,
  };
}

const included = (a: AccountSnapshot) => a.status !== "error";

function totalsOf(accts: AccountSnapshot[], xrpUsd: number | null): Totals {
  const inc = accts.filter(included);
  const totalXrp = inc.reduce((s, a) => s + a.totalXrp, 0);
  const unpricedCount = inc.reduce((s, a) => s + a.unpricedCount, 0);
  return {
    totalXrp,
    totalUsd: xrpUsd ? totalXrp * xrpUsd : null,
    lockedReserveXrp: inc.reduce((s, a) => s + a.reserve.lockedXrp, 0),
    offerCommittedXrp: inc.reduce((s, a) => s + a.offerCommittedXrp, 0),
    freeXrp: inc.reduce((s, a) => s + a.freeXrp, 0),
    unpricedCount,
    accounts: inc.length,
    complete: unpricedCount === 0 && inc.length === accts.length && inc.every((a) => a.status === "ok" || a.status === "unfunded"),
  };
}

export function aggregate(
  accounts: AccountSnapshot[],
  xrpUsd: number | null,
  cfg: { concentrationWarn: number; driftWarnPct: number },
): PortfolioAggregate {
  const inc = accounts.filter(included);
  const blended = totalsOf(accounts, xrpUsd);

  // By-asset allocation (priced holdings only; unpriced never guessed).
  const map = new Map<string, AssetAllocation>();
  for (const a of inc)
    for (const h of a.holdings) {
      const cur = map.get(h.key) ?? { key: h.key, symbol: h.symbol, issuer: h.issuer, amount: 0, valueXrp: 0, share: 0 };
      cur.amount += h.amount;
      cur.valueXrp += h.valueXrp ?? 0;
      map.set(h.key, cur);
    }
  const byAsset = [...map.values()].sort((a, b) => b.valueXrp - a.valueXrp);
  const total = blended.totalXrp;
  for (const x of byAsset) x.share = total > 0 ? x.valueXrp / total : 0;
  const hhi = byAsset.reduce((s, x) => s + x.share ** 2, 0);

  const accShares = inc.map((a) => ({ a, share: total > 0 ? a.totalXrp / total : 0 })).sort((x, y) => y.share - x.share);
  const topAssetShare = byAsset[0]?.share ?? 0;

  // Drift vs targets (targets normalized over accounts that have one).
  const targeted = accounts.filter((a) => a.targetRatio !== null && (a.targetRatio as number) > 0);
  const tSum = targeted.reduce((s, a) => s + (a.targetRatio as number), 0);
  const baseTotal = targeted.filter(included).reduce((s, a) => s + a.totalXrp, 0);
  const drift: DriftRow[] = targeted.map((a) => {
    const targetShare = (a.targetRatio as number) / tSum;
    const actualShare = baseTotal > 0 && included(a) ? a.totalXrp / baseTotal : 0;
    const reliable = a.status === "ok" && a.unpricedCount === 0 && targeted.every((t) => t.status === "ok" && t.unpricedCount === 0);
    return {
      address: a.address,
      label: a.label,
      targetShare,
      actualShare,
      driftPct: (actualShare - targetShare) * 100,
      driftXrp: (actualShare - targetShare) * baseTotal,
      reliable,
    };
  });

  return {
    blended,
    slots: totalsOf(accounts.filter((a) => a.kind === "slot"), xrpUsd),
    watch: totalsOf(accounts.filter((a) => a.kind === "watch"), xrpUsd),
    byAsset,
    concentration: {
      topAsset: byAsset[0]?.key ?? null,
      topAssetShare,
      hhi,
      effectiveAssets: hhi > 0 ? 1 / hhi : 0,
      topAccount: accShares[0]?.a.label ?? null,
      topAccountShare: accShares[0]?.share ?? 0,
      warn: topAssetShare >= cfg.concentrationWarn,
    },
    drift,
    driftWarn: drift.some((d) => d.reliable && Math.abs(d.driftPct) >= cfg.driftWarnPct),
    missingAccounts: accounts.filter((a) => !included(a)).map((a) => a.label),
  };
}
