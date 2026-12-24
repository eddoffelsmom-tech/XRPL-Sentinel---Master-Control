import { safeJson } from "./redact";

export interface AuditExportRow {
  id: number;
  ts: Date;
  event: string;
  network: string;
  xrp: number;
  intent: unknown;
  decision: unknown;
}

const COLUMNS = ["id", "timestamp_utc", "event", "network", "xrp", "intent", "decision"] as const;

function cell(value: string | number): string {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Serialize caller-supplied read-only audit rows; this module performs no DB or route access. */
export function auditCsv(rows: readonly AuditExportRow[]): string {
  const lines = [COLUMNS.map(cell).join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.id,
        row.ts.toISOString(),
        row.event,
        row.network,
        row.xrp,
        safeJson(row.intent),
        safeJson(row.decision),
      ]
        .map(cell)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}
