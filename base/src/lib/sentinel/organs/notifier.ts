import { Organ } from "../organ";
import { redactText } from "../redact";
import type { AlertInput } from "../store";

/**
 * Notifier — optional phone push via ntfy (https://ntfy.sh or self-hosted).
 * Enabled only when NTFY_TOPIC is set. Pushes ONLY actionable signals and
 * warn/critical health alerts — shadow/blocked decisions are never pushed.
 * Hard-capped at 12 pushes/hour. Text is redacted and ASCII-sanitised for headers.
 */
export class NotifierOrgan extends Organ {
  readonly id = "notifier";
  readonly name = "Push notifier";
  readonly description = "Optional ntfy push for actionable signals and health alerts.";

  private sent: number[] = [];

  protected async onStart() {
    this.subscribe<AlertInput>("alert", (a) => this.maybePush(a));
  }

  static enabled() {
    return !!process.env.NTFY_TOPIC?.trim();
  }

  private async maybePush(a: AlertInput) {
    const topic = process.env.NTFY_TOPIC?.trim();
    if (!topic) return;
    const worthy = a.actionable === true || a.severity === "warn" || a.severity === "critical";
    if (!worthy) return;
    const now = Date.now();
    this.sent = this.sent.filter((t) => now - t < 3600_000);
    if (this.sent.length >= 12) return;
    this.sent.push(now);
    const server = (process.env.NTFY_SERVER?.trim() || "https://ntfy.sh").replace(/\/$/, "");
    const ascii = (s: string) => redactText(s).replace(/[^\x20-\x7e]/g, "-").slice(0, 120);
    const headers: Record<string, string> = {
      Title: ascii(a.title),
      Priority: a.severity === "critical" ? "5" : a.severity === "warn" ? "4" : "3",
      Tags: a.kind === "health" ? "warning" : "chart_with_upwards_trend",
    };
    const auth = process.env.NTFY_TOKEN?.trim();
    if (auth) headers.Authorization = `Bearer ${auth}`;
    try {
      const r = await fetch(`${server}/${encodeURIComponent(topic)}`, {
        method: "POST",
        headers,
        body: redactText(a.body ?? a.title).slice(0, 500),
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) this.log.warn(`ntfy push failed: HTTP ${r.status}`);
    } catch (e) {
      this.log.warn(`ntfy push failed: ${e instanceof Error ? e.message : "error"}`);
    }
  }
}
