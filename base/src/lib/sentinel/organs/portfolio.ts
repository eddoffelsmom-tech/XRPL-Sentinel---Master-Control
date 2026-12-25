import { asc } from "drizzle-orm";
import { db } from "@/db";
import { sentinelAccounts, sentinelPortfolioSnapshots } from "@/db/schema";
import { Organ } from "../organ";
import { getSetting } from "../settings";
import type { PortfolioSnapshot, RadarSnapshot } from "../types";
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

const READ_ONLY_METHODS = new Set(["server_info", "account_info", "account_lines", "account_offers", "amm_info"]);
const ENDPOINTS: Record<string, string> = {
  mainnet: "https://xrplcluster.com",
  testnet: "https://s.altnet.rippletest.net:51234",
  devnet: "https://s.devnet.rippletest.net:51234",
};

interface Row {
  address: string;
  label: string;
  kind: string;
  targetRatio: number | null;
  network: string;
}

class RpcError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

async function rpc<T>(url: string, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
  if (!READ_ONLY_METHODS.has(method)) throw new RpcError("forbiddenMethod", "XRPL method is not read-only");
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, params: [params] }),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!response.ok) throw new RpcError("http", `HTTP ${response.status}`);
  const json = (await response.json()) as { result?: Record<string, unknown> };
  const result = json.result;
  if (!result) throw new RpcError("badResponse", "Missing XRPL result");
  if (result.status === "error") throw new RpcError(String(result.error ?? "error"), "XRPL read failed");
  return result as T;
}

async function rpcPaged<T>(url: string, method: "account_lines" | "account_offers", params: Record<string, unknown>, listKey: "lines" | "offers", timeoutMs: number): Promise<T[]> {
  const output: T[] = [];
  let marker: unknown;
  for (let page = 0; page < 6; page++) {
    const result: Record<string, unknown> = await rpc(url, method, { ...params, limit: 400, ...(marker ? { marker } : {}) }, timeoutMs);
    output.push(...((result[listKey] as T[] | undefined) ?? []));
    marker = result.marker;
    if (!marker) return output;
  }
  throw new RpcError("tooManyPages", `${method} exceeded the pagination limit`);
}

function classicAddress(address: string): boolean {
  return /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(address);
}

function errorCode(error: unknown): string {
  return error instanceof RpcError ? error.code : error instanceof Error ? error.name : "requestFailed";
}

async function fetchRaw(row: Row, timeoutMs: number): Promise<RawAccount> {
  const url = ENDPOINTS[row.network];
  if (!url) throw new RpcError("noEndpoint", "No public XRPL endpoint for this network");
  const meta = {
    address: row.address,
    label: row.label,
    kind: (row.kind === "slot" ? "slot" : "watch") as "slot" | "watch",
    network: row.network,
    targetRatio: row.targetRatio,
  };

  const server = await rpc<{ info: { validated_ledger?: { reserve_base_xrp: number; reserve_inc_xrp: number } } }>(url, "server_info", {}, timeoutMs);
  const reserveBaseXrp = server.info.validated_ledger?.reserve_base_xrp ?? 1;
  const reserveIncXrp = server.info.validated_ledger?.reserve_inc_xrp ?? 0.2;
  let balanceDrops: string | null = null;
  let ownerCount = 0;
  try {
    const account = await rpc<{ account_data: { Balance: string; OwnerCount: number } }>(
      url,
      "account_info",
      { account: row.address, ledger_index: "validated" },
      timeoutMs,
    );
    balanceDrops = account.account_data.Balance;
    ownerCount = account.account_data.OwnerCount;
  } catch (error) {
    if (!(error instanceof RpcError && error.code === "actNotFound")) throw error;
  }

  if (balanceDrops === null) {
    return { ...meta, balanceDrops, ownerCount, lines: [], offers: [], amm: [], reserveBaseXrp, reserveIncXrp };
  }

  const linesRaw = await rpcPaged<{ account: string; balance: string; currency: string }>(
    url,
    "account_lines",
    { account: row.address, ledger_index: "validated" },
    "lines",
    timeoutMs,
  );
  const lines: RawLine[] = linesRaw.map((line) => ({ currency: line.currency, issuer: line.account, balance: line.balance }));
  const offersRaw = await rpcPaged<{ taker_gets: Amount; taker_pays: Amount }>(
    url,
    "account_offers",
    { account: row.address, ledger_index: "validated" },
    "offers",
    timeoutMs,
  );
  const offers: RawOffer[] = offersRaw.map((offer) => ({ takerGets: offer.taker_gets, takerPays: offer.taker_pays }));
  const amm: RawAmm[] = [];
  let ammLookupFailed = 0;
  for (const line of lines.filter((item) => item.currency.length === 40 && item.currency.toUpperCase().startsWith("03") && Number(item.balance) > 0)) {
    try {
      const result = await rpc<{ amm: { amount: Amount; amount2: Amount; lp_token: { value: string } } }>(
        url,
        "amm_info",
        { amm_account: line.issuer },
        timeoutMs,
      );
      amm.push({
        lpIssuer: line.issuer,
        lpBalance: line.balance,
        lpTotal: result.amm.lp_token.value,
        poolAmount: result.amm.amount,
        poolAmount2: result.amm.amount2,
      });
    } catch {
      ammLookupFailed++;
    }
  }
  return { ...meta, balanceDrops, ownerCount, lines, offers, amm, ...(ammLookupFailed ? { ammLookupFailed: Array(ammLookupFailed).fill("unavailable") } : {}), reserveBaseXrp, reserveIncXrp };
}

export class PortfolioOrgan extends Organ {
  readonly id = "portfolio";
  readonly name = "Portfolio (watch-only)";
  readonly description = "Read-only balances, trust lines, offers, AMM positions, reserves, drift and concentration.";
  readonly requires = ["radar"];

  private lastRaw = new Map<string, { raw: RawAccount; at: number }>();
  private lastSnapshotWrite = 0;
  private missingAddressesLogged = false;

  protected async onStart(): Promise<void> {
    const settings = await getSetting("portfolio");
    this.every("poll", settings.pollS * 1000, () => this.poll());
    await this.poll();
  }

  private async poll(): Promise<void> {
    const settings = await getSetting("portfolio");
    const rows: Row[] = await db.select().from(sentinelAccounts).orderBy(asc(sentinelAccounts.id));
    const radar = this.hub.getState<RadarSnapshot>("radar");
    const prices: Prices = { xrpUsd: radar?.prices.xrp ?? null, stable: settings.stable };
    const now = Date.now();

    const live = new Set(rows.map((row) => row.address));
    for (const address of this.lastRaw.keys()) if (!live.has(address)) this.lastRaw.delete(address);

    if (rows.length === 0) {
      const note = "No watched addresses configured; add a public XRPL address to create a portfolio snapshot.";
      const snapshot: PortfolioSnapshot = {
        ts: now,
        xrpUsd: prices.xrpUsd,
        accounts: [],
        aggregate: aggregate([], prices.xrpUsd, settings),
        note,
      };
      this.hub.setState("portfolio", snapshot);
      if (!this.missingAddressesLogged) this.log.info(note);
      this.missingAddressesLogged = true;
      return;
    }
    this.missingAddressesLogged = false;

    const accounts: AccountSnapshot[] = [];
    const notes: string[] = [];
    for (const row of rows) {
      const meta = {
        address: row.address,
        label: row.label,
        kind: (row.kind === "slot" ? "slot" : "watch") as "slot" | "watch",
        network: row.network,
        targetRatio: row.targetRatio,
      };
      if (!classicAddress(row.address)) {
        accounts.push(emptyAccountSnapshot(meta, "invalid classic address"));
        notes.push(`Watched address "${row.label}" is invalid; its snapshot is empty.`);
        continue;
      }
      try {
        const raw = await fetchRaw(row, settings.rpcTimeoutMs);
        this.lastRaw.set(row.address, { raw, at: Date.now() });
        const failed = raw.ammLookupFailed?.length ? `AMM pool lookup failed for ${raw.ammLookupFailed.length} position(s)` : undefined;
        accounts.push(buildAccountSnapshot(raw, prices, { fetchedAt: Date.now(), error: failed }));
        if (raw.balanceDrops === null) notes.push(`Watched address "${row.label}" is not funded on ${row.network}; its snapshot is empty.`);
      } catch (error) {
        const code = errorCode(error);
        const previous = this.lastRaw.get(row.address);
        if (previous) {
          accounts.push(buildAccountSnapshot({ ...previous.raw, ...meta }, prices, { status: "stale", error: code, fetchedAt: previous.at }));
        } else {
          accounts.push(emptyAccountSnapshot(meta, code));
          notes.push(`Watched address "${row.label}" could not be read; its snapshot is empty (${code}).`);
        }
      }
    }

    const combined = aggregate(accounts, prices.xrpUsd, settings);
    const snapshot: PortfolioSnapshot = { ts: now, xrpUsd: prices.xrpUsd, accounts, aggregate: combined, ...(notes.length ? { note: notes.join(" ") } : {}) };
    this.hub.setState("portfolio", snapshot);

    if (now - this.lastSnapshotWrite >= settings.snapshotEveryS * 1000) {
      const scopes = [
        { scope: "blended", totals: combined.blended },
        { scope: "slots", totals: combined.slots },
        { scope: "watch", totals: combined.watch },
      ].map(({ scope, totals }) => ({
        scope,
        totalXrp: totals.totalXrp,
        totalUsd: totals.totalUsd,
        complete: totals.complete,
        payload: totals as unknown as Record<string, unknown>,
      }));
      const perAccount = accounts
        .filter((account) => account.status !== "error")
        .map((account) => ({
          scope: account.address,
          totalXrp: account.totalXrp,
          totalUsd: account.totalUsd,
          complete: account.status === "ok" && account.unpricedCount === 0,
          payload: account as unknown as Record<string, unknown>,
        }));
      await db.insert(sentinelPortfolioSnapshots).values([...scopes, ...perAccount]);
      this.lastSnapshotWrite = now;
    }
  }
}
