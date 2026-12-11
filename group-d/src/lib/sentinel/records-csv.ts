/**
 * Pure helpers for the per-slot records / tax CSV export (no DB, no I/O).
 */
import { redactText } from "./redact";

export const CSV_COLUMNS = [
  "timestamp_utc",
  "record_id",
  "slot",
  "network",
  "status",
  "simulated",
  "side",
  "recipe",
  "origin",
  "asset",
  "amount",
  "quote_asset",
  "quote_amount",
  "price",
  "fee_xrp",
  "tx_hash",
  "note",
] as const;

export type Kind = "tax" | "audit";
export const NETWORKS = ["mainnet", "testnet", "devnet"] as const;

export interface ExportQuery {
  slot: string; // "*" = every slot
  kind: Kind;
  network: (typeof NETWORKS)[number] | "any";
  from: Date | null; // inclusive
  to: Date | null; // exclusive
}

const SLOT_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseDay(s: string, label: string): Date {
  if (DATE_ONLY.test(s)) {
    const d = new Date(`${s}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw new Error(`invalid ${label} date`);
    return d;
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid ${label} timestamp`);
  return d;
}

/**
 * Parses and validates query params. `to` given as a bare date is INCLUSIVE of
 * that day (stored as the next midnight, exclusive). Throws Error(message) on bad input.
 */
export function parseExportQuery(sp: URLSearchParams): ExportQuery {
  const slot = sp.get("slot");
  if (!slot) throw new Error("slot is required (use slot=* for all slots)");
  if (slot !== "*" && !SLOT_RE.test(slot)) throw new Error("invalid slot");

  const kind = (sp.get("kind") ?? "tax") as Kind;
  if (kind !== "tax" && kind !== "audit") throw new Error("kind must be 'tax' or 'audit'");

  // Tax records default to mainnet only: testnet/devnet XRP has no value.
  const netRaw = sp.get("network") ?? (kind === "tax" ? "mainnet" : "any");
  if (netRaw !== "any" && !(NETWORKS as readonly string[]).includes(netRaw)) throw new Error("invalid network");

  let from: Date | null = null;
  let to: Date | null = null;
  const year = sp.get("year");
  if (year) {
    if (!/^\d{4}$/.test(year)) throw new Error("invalid year");
    const y = Number(year);
    from = new Date(Date.UTC(y, 0, 1));
    to = new Date(Date.UTC(y + 1, 0, 1));
  }
  if (sp.get("from")) from = parseDay(sp.get("from")!, "from");
  if (sp.get("to")) {
    const raw = sp.get("to")!;
    const d = parseDay(raw, "to");
    to = DATE_ONLY.test(raw) ? new Date(d.getTime() + 86_400_000) : d;
  }
  if (from && to && from >= to) throw new Error("'from' must be before 'to'");
  return { slot, kind, network: netRaw as ExportQuery["network"], from, to };
}

/** Text cells that a spreadsheet could interpret as a formula get a leading apostrophe. */
export function guardFormula(s: string): string {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

export function csvCell(v: string | number | boolean | null | undefined, opts: { text?: boolean } = {}): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (opts.text) s = guardFormula(s);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface RecordRow {
  id: number;
  ts: Date;
  slot: string;
  network: string;
  status: string;
  side: string;
  recipe: string;
  origin: string;
  xrp: string;
  quoteAsset: string | null;
  quoteAmount: string | null;
  price: string | null;
  feeXrp: string | null;
  txHash: string | null;
  detail: string;
}

const NUMERIC = /^-?\d+(\.\d+)?$/;
const num = (v: string | null) => (v !== null && NUMERIC.test(v) ? v : "");

export function csvHeader(): string {
  return CSV_COLUMNS.join(",") + "\r\n";
}

export function csvRow(r: RecordRow): string {
  const t = { text: true };
  return (
    [
      csvCell(r.ts.toISOString()),
      csvCell(r.id),
      csvCell(r.slot, t),
      csvCell(r.network, t),
      csvCell(r.status, t),
      csvCell(r.status === "simulated"),
      csvCell(r.side, t),
      csvCell(r.recipe, t),
      csvCell(r.origin, t),
      csvCell("XRP"),
      csvCell(num(r.xrp)),
      csvCell(r.quoteAsset, t),
      csvCell(num(r.quoteAmount)),
      csvCell(num(r.price)),
      csvCell(num(r.feeXrp)),
      csvCell(r.txHash && /^[0-9A-Fa-f]{64}$/.test(r.txHash) ? r.txHash.toUpperCase() : r.txHash, t),
      csvCell(redactText(r.detail, { keepTxHashes: true }).slice(0, 500), t),
    ].join(",") + "\r\n"
  );
}

export function exportFilename(q: ExportQuery, now = new Date()): string {
  const slot = q.slot === "*" ? "all-slots" : q.slot;
  const range =
    q.from || q.to
      ? `${q.from ? q.from.toISOString().slice(0, 10) : "start"}_${q.to ? new Date(q.to.getTime() - 1).toISOString().slice(0, 10) : "now"}`
      : now.toISOString().slice(0, 10);
  return `sentinel-${q.kind}-${slot}-${range}.csv`.replace(/[^A-Za-z0-9_.-]/g, "_");
}
