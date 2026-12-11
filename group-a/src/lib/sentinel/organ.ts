import { getHub, type Hub, type OrganInfo } from "./hub";
import { logger } from "./logger";

export interface Field {
  key: string;
  label: string;
  type: "number" | "text" | "boolean" | "select";
  help?: string;
}

/**
 * LOCKED contract (HANDOFF §2). Supervised periodic tasks (backoff 1s→60s, heartbeat) and
 * auto-cleaned subscriptions.
 */
export abstract class Organ {
  abstract readonly id: string;
  abstract readonly name: string;
  abstract readonly description: string;
  readonly requires: string[] = [];
  readonly configSchema: Field[] = [];

  protected hub: Hub;
  private running = false;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private offs: Array<() => void> = [];
  private lastBeat: number | null = null;
  private restarts = 0;
  private lastError: string | null = null;
  private backoff = false;

  constructor(hub: Hub = getHub()) {
    this.hub = hub;
  }

  protected abstract onStart(): void | Promise<void>;
  protected onStop(): void | Promise<void> {}

  isRunning(): boolean {
    return this.running;
  }

  info(): OrganInfo {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      requires: this.requires,
      status: !this.running ? "stopped" : this.backoff ? "backoff" : "running",
      lastBeat: this.lastBeat,
      restarts: this.restarts,
      lastError: this.lastError,
    };
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.hub.registerOrgan(this.id, () => this.info());
    this.lastBeat = Date.now();
    await this.onStart();
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const off of this.offs.splice(0)) off();
    await this.onStop();
  }

  protected subscribe<T>(topic: string, handler: (payload: T) => void | Promise<void>): void {
    this.offs.push(this.hub.bus.subscribe<T>(topic, handler));
  }

  /** Supervised loop: failures back off 1s→60s (doubling) and never kill the organ. */
  protected every(name: string, interval: number | (() => number), fn: () => void | Promise<void>): void {
    let failures = 0;
    const log = logger(this.id);
    const tick = async () => {
      if (!this.running) return;
      let next: number;
      try {
        await fn();
        failures = 0;
        this.backoff = false;
        this.lastBeat = Date.now();
        next = typeof interval === "function" ? interval() : interval;
      } catch (e) {
        failures++;
        this.restarts++;
        this.backoff = true;
        this.lastError = e instanceof Error ? e.message : String(e);
        next = Math.min(60_000, 1000 * 2 ** (failures - 1));
        log.warn(`task ${name} failed; retry in ${next}ms`, { error: this.lastError });
      }
      if (this.running) this.schedule(tick, next);
    };
    this.schedule(tick, 0);
  }

  private schedule(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    t.unref?.();
    this.timers.add(t);
  }
}
