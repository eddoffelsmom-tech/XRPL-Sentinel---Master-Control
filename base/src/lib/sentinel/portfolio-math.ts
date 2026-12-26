// Pure portfolio math: no I/O, no keys. Input is raw watch-only ledger data.
const isHex40 = (c: string) => c.length === 40 && /^[0-9A-Fa-f]{40}$/.test(c);
const isLpCurrency = (c: string): boolean => isHex40(c) && c.toUpperCase().startsWith("03");

function decodeCurrency(code: string): string {
  if (isHex40(code)) {
    const txt = Buffer.from(code, "hex").toString("ascii").replace(/\0+$/, "");
    if (txt.length > 0 && /^[\x20-\x7E]+$/.test(txt)) return txt;
    return code.slice(0, 8).toUpperCase();
  }
  return code;
}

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
  lpIssuer: string;
  lpBalance: string;
  lpTotal: string;
  poolAmount: Amount;
  poolAmount2: Amount;
}
export interface RawAccount {
  address: string;
  label: string;
  kind: "watch" | "slot";
  network: string;
  targetRatio: number | null;
  balanceDrops: string | null;
  ownerCount: number;
  lines: RawLine[];
  offers: RawOffer[];
  amm: RawAmm[];
  ammLookupFailed?: string[];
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
  driftPct: number;
  driftXrp: number;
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
  const bal = unfunded ? 0 : num(raw.balanceDrops ?? "0") / 1e6;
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
  for (const line of raw.lines) {
    const balance = num(line.balance);
    if (balance < 0) {
      liabilityLines++;
      continue;
    }
    if (balance === 0) continue;
    if (isLpCurrency(line.currency)) {
      const amm = ammByIssuer.get(line.issuer);
      if (!amm) {
        unresolvedLp++;
        holdings.push({ key: `LP:${line.issuer}`, symbol: "AMM-LP", issuer: line.issuer, location: "amm", amount: balance, valueXrp: null });
        continue;
      }
      const total = num(amm.lpTotal);
      const share = total > 0 ? num(amm.lpBalance) / total : 0;
      for (const side of [amm.poolAmount, amm.poolAmount2]) {
        const parsed = parseAmount(side);
        push(parsed.symbol, parsed.issuer, "amm", parsed.value * share);
      }
      continue;
    }
    push(decodeCurrency(line.currency), line.issuer, "wallet", balance);
  }

  const priced = holdings.filter((holding) => holding.valueXrp !== null);
  const totalXrp = priced.reduce((s, holding) => s + (holding.valueXrp ?? 0), 0);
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

const included = (account: AccountSnapshot) => account.status !== "error";

function totalsOf(accounts: AccountSnapshot[], xrpUsd: number | null): Totals {
  const includedAccounts = accounts.filter(included);
  const totalXrp = includedAccounts.reduce((s, account) => s + account.totalXrp, 0);
  const unpricedCount = includedAccounts.reduce((s, account) => s + account.unpricedCount, 0);
  return {
    totalXrp,
    totalUsd: xrpUsd ? totalXrp * xrpUsd : null,
    lockedReserveXrp: includedAccounts.reduce((s, account) => s + account.reserve.lockedXrp, 0),
    offerCommittedXrp: includedAccounts.reduce((s, account) => s + account.offerCommittedXrp, 0),
    freeXrp: includedAccounts.reduce((s, account) => s + account.freeXrp, 0),
    unpricedCount,
    accounts: includedAccounts.length,
    complete: unpricedCount === 0 && includedAccounts.length === accounts.length && includedAccounts.every((a) => a.status === "ok" || a.status === "unfunded"),
  };
}

export function aggregate(
  accounts: AccountSnapshot[],
  xrpUsd: number | null,
  cfg: { concentrationWarn: number; driftWarnPct: number },
): PortfolioAggregate {
  const includedAccounts = accounts.filter(included);
  const blended = totalsOf(accounts, xrpUsd);
  const map = new Map<string, AssetAllocation>();
  for (const account of includedAccounts)
    for (const holding of account.holdings) {
      const current = map.get(holding.key) ?? { key: holding.key, symbol: holding.symbol, issuer: holding.issuer, amount: 0, valueXrp: 0, share: 0 };
      current.amount += holding.amount;
      current.valueXrp += holding.valueXrp ?? 0;
      map.set(holding.key, current);
    }
  const byAsset = [...map.values()].sort((a, b) => b.valueXrp - a.valueXrp);
  const total = blended.totalXrp;
  for (const asset of byAsset) asset.share = total > 0 ? asset.valueXrp / total : 0;
  const hhi = byAsset.reduce((s, asset) => s + asset.share ** 2, 0);
  const accountShares = includedAccounts
    .map((account) => ({ account, share: total > 0 ? account.totalXrp / total : 0 }))
    .sort((a, b) => b.share - a.share);
  const topAssetShare = byAsset[0]?.share ?? 0;

  const targeted = accounts.filter((account) => account.targetRatio !== null && account.targetRatio > 0);
  const targetSum = targeted.reduce((s, account) => s + (account.targetRatio ?? 0), 0);
  const baseTotal = targeted.filter(included).reduce((s, account) => s + account.totalXrp, 0);
  const drift: DriftRow[] = targeted.map((account) => {
    const targetShare = (account.targetRatio ?? 0) / targetSum;
    const actualShare = baseTotal > 0 && included(account) ? account.totalXrp / baseTotal : 0;
    const reliable = account.status === "ok" && account.unpricedCount === 0 && targeted.every((t) => t.status === "ok" && t.unpricedCount === 0);
    return {
      address: account.address,
      label: account.label,
      targetShare,
      actualShare,
      driftPct: (actualShare - targetShare) * 100,
      driftXrp: (actualShare - targetShare) * baseTotal,
      reliable,
    };
  });

  return {
    blended,
    slots: totalsOf(accounts.filter((account) => account.kind === "slot"), xrpUsd),
    watch: totalsOf(accounts.filter((account) => account.kind === "watch"), xrpUsd),
    byAsset,
    concentration: {
      topAsset: byAsset[0]?.key ?? null,
      topAssetShare,
      hhi,
      effectiveAssets: hhi > 0 ? 1 / hhi : 0,
      topAccount: accountShares[0]?.account.label ?? null,
      topAccountShare: accountShares[0]?.share ?? 0,
      warn: topAssetShare >= cfg.concentrationWarn,
    },
    drift,
    driftWarn: drift.some((row) => row.reliable && Math.abs(row.driftPct) >= cfg.driftWarnPct),
    missingAccounts: accounts.filter((account) => !included(account)).map((account) => account.label),
  };
}
