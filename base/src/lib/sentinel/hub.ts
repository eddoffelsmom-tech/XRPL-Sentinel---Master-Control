import { EventBus } from "./eventbus";
import { logger } from "./log";
import type { Organ, HubApi } from "./organ";
import { insertAlert, type AlertInput } from "./store";
import { ensureAuditAppendOnly } from "./bootstrap";
import { RadarOrgan } from "./organs/radar";
import { WatchdogOrgan } from "./organs/watchdog";
import { NotifierOrgan } from "./organs/notifier";

const log = logger("hub");

/**
 * Hub — owns the EventBus, the organ registry and published snapshots.
 * Runs inside the Next.js server process (started from instrumentation.ts).
 *
 * Thread/concurrency model (replaces the asyncio-thread ⇄ Qt design):
 * one Node event loop; UI/phone clients never touch organs or the DB directly,
 * they read immutable snapshots via /api/state. Postgres serialises writes.
 */
export class Hub implements HubApi {
  readonly bus = new EventBus();
  private list: Organ[] = [];
  private state = new Map<string, unknown>();
  startedAt = 0;
  started = false;

  register(o: Organ) {
    o.attach(this);
    this.list.push(o);
  }

  organs() {
    return this.list;
  }

  setState(key: string, value: unknown) {
    this.state.set(key, value);
  }

  getState<T>(key: string) {
    return this.state.get(key) as T | undefined;
  }

  async notify(alert: AlertInput) {
    const row = await insertAlert(alert);
    this.bus.publish("alert", { ...alert, id: row.id });
  }

  async start() {
    if (this.started) return;
    this.started = true;
    this.startedAt = Date.now();
    try {
      await ensureAuditAppendOnly();
    } catch (e) {
      log.error(`audit hardening failed (is the schema pushed?): ${String(e)}`);
    }
    const ids = new Set(this.list.map((o) => o.id));
    for (const o of this.list) {
      const missing = o.requires.filter((r) => !ids.has(r));
      if (missing.length) {
        log.error(`organ ${o.id} skipped — missing requirement(s): ${missing.join(", ")}`);
        continue;
      }
      try {
        await o.start();
        log.info(`organ ${o.id} started`);
      } catch (e) {
        log.error(`organ ${o.id} failed to start: ${String(e)}`);
      }
    }
  }

  async stop() {
    for (const o of [...this.list].reverse()) await o.stop().catch(() => undefined);
    this.started = false;
  }
}

const g = globalThis as typeof globalThis & { __sentinelHub?: Hub };

/** Idempotent: safe to call from instrumentation and from API routes. */
export function ensureHub(): Hub {
  if (!g.__sentinelHub) {
    const hub = new Hub();
    hub.register(new RadarOrgan());
    hub.register(new WatchdogOrgan());
    hub.register(new NotifierOrgan());
    g.__sentinelHub = hub;
    void hub.start();
  }
  return g.__sentinelHub;
}
