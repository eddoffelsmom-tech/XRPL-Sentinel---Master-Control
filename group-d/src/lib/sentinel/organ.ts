import type { EventBus, Handler } from "./bus";
import { logger, type Logger } from "./logger";

export type Severity = "info" | "warn" | "crit";

export interface AlertInput {
  source: string;
  severity: Severity;
  /** Dedup / cooldown key. */
  key: string;
  title: string;
  body?: string;
  actionable?: boolean;
  /** Minimum seconds between two alerts with the same key (default 300). */
  cooldownS?: number;
}

export interface OrgansStatus {
  id: string;
  name: string;
  state: "stopped" | "running" | "degraded";
  lastBeat: number | null;
  restarts: number;
  lastError: string | null;
}

export interface HubApi {
  bus: EventBus;
  notify(alert: AlertInput): Promise<boolean>;
  setState(key: string, snapshot: unknown): void;
  getState<T = unknown>(key: string): T | undefined;
  organs(): OrgansStatus[];
}

export interface Field {
  key: string;
  label: string;
  type: "number" | "string" | "boolean";
  default: unknown;
}

const BACKOFF_MIN = 1_000;
const BACKOFF_MAX = 60_000;

/** Supervised background unit. Tasks never die silently: errors back off and retry. */
export abstract class Organ {
  abstract readonly id: string;
  abstract readonly name: string;
  abstract readonly description: string;
  readonly requires: string[] = [];
  readonly configSchema: Field[] = [];

  hub!: HubApi;
  protected log: Logger;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private unsubs: Array<() => void> = [];
  private running = false;
  private lastBeat: number | null = null;
  private restarts = 0;
  private lastError: string | null = null;
  private failing = 0;

  constructor() {
    this.log = logger(this.constructor.name.toLowerCase());
  }

  protected async onStart(): Promise<void> {}
  protected async onStop(): Promise<void> {}

  async start(hub: HubApi): Promise<void> {
    this.hub = hub;
    this.running = true;
    await this.onStart();
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const u of this.unsubs.splice(0)) u();
    await this.onStop();
  }

  status(): OrgansStatus {
    return {
      id: this.id,
      name: this.name,
      state: !this.running ? "stopped" : this.failing > 0 ? "degraded" : "running",
      lastBeat: this.lastBeat,
      restarts: this.restarts,
      lastError: this.lastError,
    };
  }

  protected beat(): void {
    this.lastBeat = Date.now();
  }

  /** Subscription is auto-removed on stop(). */
  protected subscribe<T = unknown>(topic: string, handler: Handler<T>): void {
    this.unsubs.push(this.hub.bus.on(topic, handler));
  }

  /**
   * Run `fn` every `ms` (self-scheduling, never overlapping). On failure the
   * delay backs off 1s → 60s and the task is retried; success resets it.
   */
  protected every(name: string, ms: number | (() => number), fn: () => Promise<void>): void {
    const interval = () => (typeof ms === "function" ? ms() : ms);
    let backoff = BACKOFF_MIN;
    const run = async () => {
      if (!this.running) return;
      let delay: number;
      try {
        await fn();
        this.beat();
        this.failing = 0;
        backoff = BACKOFF_MIN;
        delay = interval();
      } catch (e) {
        this.failing += 1;
        this.restarts += 1;
        this.lastError = `${name}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
        this.log.error(`task '${name}' failed; retrying in ${backoff}ms`, e);
        delay = backoff;
        backoff = Math.min(backoff * 2, BACKOFF_MAX);
      }
      if (!this.running) return;
      const t = setTimeout(() => {
        this.timers.delete(t);
        void run();
      }, delay);
      t.unref?.();
      this.timers.add(t);
    };
    const t0 = setTimeout(() => {
      this.timers.delete(t0);
      void run();
    }, 0);
    t0.unref?.();
    this.timers.add(t0);
  }
}
