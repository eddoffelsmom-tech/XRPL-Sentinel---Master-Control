import { db } from "@/db";
import { sentinelAlerts } from "@/db/schema";
import { EventBus } from "./bus";
import { ensureSchemaExtras } from "./db-init";
import { logger } from "./logger";
import type { AlertInput, HubApi, Organ, OrgansStatus } from "./organ";
import { redactText } from "./redact";
import { Notifier } from "./organs/notifier";
import { Watchdog } from "./organs/watchdog";

const log = logger("hub");

export class Hub implements HubApi {
  readonly bus = new EventBus();
  private states = new Map<string, unknown>();
  private lastAlert = new Map<string, number>();
  private list: Organ[] = [];
  started = false;
  startedAt = Date.now();

  register(o: Organ): void {
    this.list.push(o);
  }

  setState(key: string, snapshot: unknown): void {
    this.states.set(key, snapshot);
  }
  getState<T = unknown>(key: string): T | undefined {
    return this.states.get(key) as T | undefined;
  }
  organs(): OrgansStatus[] {
    return this.list.map((o) => o.status());
  }

  /** Persist + broadcast an alert, honouring the shared per-key cooldown. */
  async notify(a: AlertInput): Promise<boolean> {
    const now = Date.now();
    const last = this.lastAlert.get(a.key) ?? 0;
    if (now - last < (a.cooldownS ?? 300) * 1000) return false;
    this.lastAlert.set(a.key, now);
    const clean = {
      source: a.source,
      severity: a.severity,
      key: a.key,
      title: redactText(a.title).slice(0, 200),
      body: redactText(a.body ?? "").slice(0, 2000),
      actionable: a.actionable === true,
    };
    try {
      const [row] = await db.insert(sentinelAlerts).values(clean).returning({ id: sentinelAlerts.id });
      this.bus.emit("alert", { ...clean, id: row.id });
    } catch (e) {
      log.error("could not persist alert; broadcasting anyway", e);
      this.bus.emit("alert", { ...clean, id: -1 });
    }
    log[a.severity === "crit" ? "error" : a.severity === "warn" ? "warn" : "info"](`alert ${a.key}: ${clean.title}`);
    return true;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.startedAt = Date.now();
    await ensureSchemaExtras();
    this.register(new Watchdog());
    this.register(new Notifier());
    for (const o of this.list) {
      try {
        await o.start(this);
        log.info(`organ started: ${o.id}`);
      } catch (e) {
        log.error(`organ ${o.id} failed to start`, e);
      }
    }
  }

  async stop(): Promise<void> {
    for (const o of this.list) await o.stop().catch(() => undefined);
    this.started = false;
  }
}

const g = globalThis as typeof globalThis & { __sentinelHub?: Hub };

/** Process-wide singleton; lazily started so routes work even if instrumentation did not run. */
export function getHub(): Hub {
  if (!g.__sentinelHub) {
    g.__sentinelHub = new Hub();
    void g.__sentinelHub.start().catch((e) => log.error("hub start failed", e));
  }
  return g.__sentinelHub;
}
