// Portfolio organ (Item 5): watch-only. Polls account_info / account_lines / account_offers / AMM positions
// for addresses in sentinel_accounts. Holds ZERO key material and uses read-only RPC methods only.
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { sentinelAccounts, sentinelPortfolioSnapshots } from "@/db/schema";
import { Organ } from "../organ";
import {
  aggregate,
  buildAccountSnapshot,
  emptyAccountSnapshot,
  type AccountSnapshot,
  type Amount,
  type Prices,
  type RawAccount,
  type RawAmm,
  type RawLine,
  type RawOffer,
} from "../portfolio-math";
import { getSettings, peekSettings, type SentinelSettings } from "../settings";
import type { PortfolioSnapshot, RadarSnapshot } from "../types";
import { endpointFor, rpc, rpcPaged, RpcError } from "../xrpl-rpc";
import { isClassicAddress, isLpCurrency } from "../xrpl-utils";

interface Row {
  address: string;
  label: string;
  kind: string;
  targetRatio: number | null;
  network: string;
}

async function fetchRaw(row: Row, s: SentinelSettings): Promise<RawAccount> {
  const url = endpointFor(s, row.network);
  const t = s.portfolio.rpcTimeoutMs;
  const meta = {
    address: row.address,
    label: row.label,
    kind: (row.kind === "slot" ? "slot" : "watch") as "slot" | "watch",
    network: row.network,
    targetRatio: row.targetRatio,
  };

  const info = await rpc<{ info: { validated_ledger?: { reserve_base_xrp: number; reserve_inc_xrp: number } } }>(url, "server_info", {}, t);
  const reserveBaseXrp = info.info.validated_ledger?.reserve_base_xrp ?? 1;
  const reserveIncXrp = info.info.validated_ledger?.reserve_inc_xrp ?? 0.2;

  let balanceDrops: string | null = null;
  let ownerCount = 0;
  try {
    const a = await rpc<{ account_data: { Balance: string; OwnerCount: number } }>(
      url,
      "account_info",
      { account: row.address, ledger_index: "validated" },
      t,
    );
    balanceDrops = a.account_data.Balance;
    ownerCount = a.account_data.OwnerCount;
  } catch (e) {
    if (!(e instanceof RpcError && e.code === "actNotFound")) throw e;
  }

  if (balanceDrops === null) {
    return { ...meta, balanceDrops, ownerCount, lines: [], offers: [], amm: [], reserveBaseXrp, reserveIncXrp };
  }

  const linesRaw = await rpcPaged<{ account: string; balance: string; currency: string }>(
    url,
    "account_lines",
    { account: row.address, ledger_index: "validated" },
    "lines",
    t,
  );
  const lines: RawLine[] = linesRaw.map((l) => ({ currency: l.currency, issuer: l.account, balance: l.balance }));

  const offersRaw = await rpcPaged<{ taker_gets: Amount; taker_pays: Amount }>(url, "account_offers", { account: row.address, ledger_index: "validated" }, "offers", t);
  const offers: RawOffer[] = offersRaw.map((o) => ({ takerGets: o.taker_gets, takerPays: o.taker_pays }));

  // AMM positions: LP tokens appear as trust lines whose issuer is the AMM account.
  const amm: RawAmm[] = [];
  const ammLookupFailed: string[] = [];
  for (const l of lines.filter((x) => isLpCurrency(x.currency) && Number(x.balance) > 0)) {
    try {
      const r = await rpc<{ amm: { amount: Amount; amount2: Amount; lp_token: { value: string } } }>(url, "amm_info", { amm_account: l.issuer }, t);
      amm.push({ lpIssuer: l.issuer, lpBalance: l.balance, lpTotal: r.amm.lp_token.value, poolAmount: r.amm.amount, poolAmount2: r.amm.amount2 });
    } catch {
      ammLookupFailed.push(l.issuer);
    }
  }

  return { ...meta, balanceDrops, ownerCount, lines, offers, amm, ammLookupFailed, reserveBaseXrp, reserveIncXrp };
}

export class PortfolioOrgan extends Organ {
  readonly id = "portfolio";
  readonly name = "Portfolio (watch-only)";
  readonly description = "Balances, trust lines, offers, AMM positions, reserves, drift and concentration. No keys.";
  readonly requires = ["radar"];

  private lastRaw = new Map<string, { raw: RawAccount; at: number }>();
  private lastSnapshotWrite = 0;

  protected onStart(): void {
    this.every("poll", () => peekSettings().portfolio.pollS * 1000, () => this.poll());
  }

  private async poll(): Promise<void> {
    const s = await getSettings();
    const rows: Row[] = await db.select().from(sentinelAccounts).orderBy(asc(sentinelAccounts.id));
    const radar = this.hub.getState<RadarSnapshot>("radar");
    const prices: Prices = { xrpUsd: radar?.cex?.price ?? null, stable: s.portfolio.stable };
    const now = Date.now();

    const live = new Set(rows.map((r) => r.address));
    for (const k of this.lastRaw.keys()) if (!live.has(k)) this.lastRaw.delete(k);

    const accounts: AccountSnapshot[] = [];
    for (const row of rows) {
      const meta = {
        address: row.address,
        label: row.label,
        kind: (row.kind === "slot" ? "slot" : "watch") as "slot" | "watch",
        network: row.network,
        targetRatio: row.targetRatio,
      };
      if (!isClassicAddress(row.address)) {
        accounts.push(emptyAccountSnapshot(meta, "invalid classic address"));
        continue;
      }
      try {
        const raw = await fetchRaw(row, s);
        this.lastRaw.set(row.address, { raw, at: Date.now() });
        const failed = raw.ammLookupFailed?.length ? `AMM pool lookup failed for ${raw.ammLookupFailed.length} position(s)` : undefined;
        accounts.push(buildAccountSnapshot(raw, prices, { fetchedAt: Date.now(), error: failed }));
      } catch (e) {
        const msg = e instanceof Error ? e.message : "error";
        const prev = this.lastRaw.get(row.address);
        if (prev) {
          // Keep last good data, revalued at current prices, but flag it stale so nothing treats it as live.
          accounts.push(buildAccountSnapshot({ ...prev.raw, ...meta }, prices, { status: "stale", error: msg, fetchedAt: prev.at }));
        } else {
          accounts.push(emptyAccountSnapshot(meta, msg));
        }
      }
    }

    const agg = aggregate(accounts, prices.xrpUsd, s.portfolio);
    const snap: PortfolioSnapshot = { ts: now, xrpUsd: prices.xrpUsd, accounts, aggregate: agg };
    this.hub.setState("portfolio", snap);

    if (rows.length && now - this.lastSnapshotWrite >= s.portfolio.snapshotEveryS * 1000) {
      this.lastSnapshotWrite = now;
      const scopes = [
        { scope: "blended", t: agg.blended },
        { scope: "slots", t: agg.slots },
        { scope: "watch", t: agg.watch },
      ].map(({ scope, t }) => ({ scope, totalXrp: t.totalXrp, totalUsd: t.totalUsd, complete: t.complete, payload: t as unknown as Record<string, unknown> }));
      const perAccount = accounts
        .filter((a) => a.status !== "error")
        .map((a) => ({ scope: a.address, totalXrp: a.totalXrp, totalUsd: a.totalUsd, complete: a.status === "ok" && a.unpricedCount === 0, payload: a as unknown as Record<string, unknown> }));
      await db.insert(sentinelPortfolioSnapshots).values([...scopes, ...perAccount]);
    }
  }
}
