import { randomUUID } from "node:crypto";
import { db } from "@/db";
import { sentinelAlerts } from "@/db/schema";
import { EventBus } from "./bus";
import { logger } from "./logger";
import { redactString } from "./redact";
import type { Alert, AlertInput, Hub, Organ, OrganStatus } from "./organ";

const log = logger("hub");

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
  }
  return o;
}

export class SentinelHub implements Hub {
  readonly bus = new EventBus();
  private states = new Map<string, unknown>();
  private registry: Organ[] = [];

  register(organ: Organ): void {
    for (const dep of organ.requires) {
      if (!this.registry.some((o) => o.id === dep)) throw new Error(`organ ${organ.id} requires ${dep} (register it first)`);
    }
    this.registry.push(organ);
  }

  async startAll(): Promise<void> {
    for (const o of this.registry) {
      try {
        await o.start();
      } catch (e) {
        o.lastError = e instanceof Error ? e.message : String(e);
        log.error(`organ ${o.id} failed to start`, e);
      }
    }
  }

  async stopAll(): Promise<void> {
    for (const o of [...this.registry].reverse()) await o.stop();
  }

  async restart(id: string): Promise<void> {
    const o = this.registry.find((x) => x.id === id);
    if (!o) return;
    await o.stop();
    o.restarts++;
    await o.start();
  }

  notify(a: AlertInput): void {
    const alert: Alert = { ...a, title: redactString(a.title), body: a.body ? redactString(a.body) : undefined, id: randomUUID() };
    // Simulated data is never actionable.
    if (alert.simulated) alert.actionable = false;
    this.bus.emit("alert", alert);
    db.insert(sentinelAlerts)
      .values({
        id: alert.id,
        severity: alert.severity,
        source: alert.source,
        title: alert.title,
        body: alert.body ?? null,
        actionable: alert.actionable === true,
        simulated: alert.simulated === true,
      })
      .catch((e) => log.warn("alert persist failed", e));
  }

  /** Snapshots are structurally cloned and deep-frozen: readers can never mutate shared state. */
  setState(key: string, snapshot: unknown): void {
    this.states.set(key, deepFreeze(structuredClone(snapshot)));
  }

  getState<T>(key: string): T | undefined {
    return this.states.get(key) as T | undefined;
  }

  allStates(): Record<string, unknown> {
    return Object.fromEntries(this.states.entries());
  }

  organs(): OrganStatus[] {
    return this.registry.map((o) => o.status());
  }
}

const g = globalThis as typeof globalThis & { __sentinelHub?: SentinelHub };
export function getHub(): SentinelHub {
  return (g.__sentinelHub ??= new SentinelHub());
}
