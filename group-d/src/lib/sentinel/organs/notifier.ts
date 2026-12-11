import { Organ } from "../organ";
import { getSettings } from "../settings";
import { redactText } from "../redact";
import { getSecret } from "../secrets";

type StoredAlert = { id: number; source: string; severity: string; title: string; body?: string };

/** ntfy push for warn/crit alerts. Topic from NTFY_TOPIC (secret store/env) or settings. */
export class Notifier extends Organ {
  readonly id = "notifier";
  readonly name = "Notifier";
  readonly description = "Pushes warn/crit alerts to ntfy";

  protected async onStart() {
    this.subscribe<StoredAlert>("alert", (a) => this.push(a));
    this.beat();
  }

  private async push(a: StoredAlert) {
    if (a.severity === "info") return;
    const s = await getSettings();
    const topic = (await getSecret("NTFY_TOPIC")) || s.notify.ntfyTopic;
    if (!topic) return;
    try {
      const res = await fetch(`${s.notify.ntfyServer.replace(/\/$/, "")}/${encodeURIComponent(topic)}`, {
        method: "POST",
        headers: {
          Title: redactText(a.title).replace(/[^\x20-\x7E]/g, "?").slice(0, 120),
          Priority: a.severity === "crit" ? "high" : "default",
          Tags: a.severity === "crit" ? "rotating_light" : "warning",
        },
        body: redactText(a.body ?? a.title).slice(0, 1000),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) this.log.warn(`ntfy responded ${res.status}`);
    } catch (e) {
      this.log.warn("ntfy push failed", e);
    }
  }
}
