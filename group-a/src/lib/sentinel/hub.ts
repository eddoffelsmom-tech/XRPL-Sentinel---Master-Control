import type { AlertEvent, AlertInput } from "./types";

type Handler = (payload: never) => void | Promise<void>;

export class EventBus {
  private handlers = new Map<string, Set<Handler>>();

  subscribe<T>(topic: string, handler: (payload: T) => void | Promise<void>): () => void {
    const set = this.handlers.get(topic) ?? new Set<Handler>();
    set.add(handler as Handler);
    this.handlers.set(topic, set);
    return () => {
      set.delete(handler as Handler);
    };
  }

  /** Fire-and-forget; a failing handler never breaks the publisher or other handlers. */
  emit<T>(topic: string, payload: T): void {
    for (const h of [...(this.handlers.get(topic) ?? [])]) {
      try {
        const r = (h as (p: T) => void | Promise<void>)(payload);
        if (r && typeof (r as Promise<void>).catch === "function") (r as Promise<void>).catch(() => undefined);
      } catch {
        /* isolated */
      }
    }
  }

  listenerCount(topic: string): number {
    return this.handlers.get(topic)?.size ?? 0;
  }
}

export interface OrganInfo {
  id: string;
  name: string;
  description: string;
  requires: string[];
  status: "running" | "backoff" | "stopped";
  lastBeat: number | null;
  restarts: number;
  lastError: string | null;
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
  }
  return o;
}

/** In-process hub: bus + immutable state snapshots + organ registry. The UI only ever sees snapshots. */
export class Hub {
  readonly bus = new EventBus();
  private states = new Map<string, unknown>();
  private registry = new Map<string, () => OrganInfo>();
  private alertSeq = 0;
  /** Set by bootstrap; failures are swallowed (alerts must still flow when the DB is down). */
  persistAlert?: (e: AlertEvent) => Promise<void>;

  notify(a: AlertInput): AlertEvent {
    const ev: AlertEvent = { ...a, id: ++this.alertSeq, ts: Date.now() };
    // Simulated data is never actionable.
    if (ev.simulated) ev.actionable = false;
    this.persistAlert?.(ev).catch(() => undefined);
    this.bus.emit("alert", ev);
    return ev;
  }

  setState(key: string, snapshot: unknown): void {
    this.states.set(key, deepFreeze(structuredClone(snapshot)));
  }

  getState<T = unknown>(key: string): T | undefined {
    return this.states.get(key) as T | undefined;
  }

  states_(): Record<string, unknown> {
    return Object.fromEntries(this.states);
  }

  registerOrgan(id: string, info: () => OrganInfo): void {
    this.registry.set(id, info);
  }

  organs(): OrganInfo[] {
    return [...this.registry.values()].map((f) => f());
  }
}

const g = globalThis as typeof globalThis & { __sentinelHub?: Hub };

/** Process-wide singleton (survives Next module re-evaluation between instrumentation and routes). */
export function getHub(): Hub {
  return (g.__sentinelHub ??= new Hub());
}
