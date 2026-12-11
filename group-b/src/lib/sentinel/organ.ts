import type { EventBus, Handler } from "./bus";
import { logger } from "./logger";

export interface Field {
  key: string;
  label: string;
  type: "number" | "string" | "boolean";
  default?: unknown;
}

export interface AlertInput {
  severity: "info" | "warn" | "critical";
  source: string;
  title: string;
  body?: string;
  actionable?: boolean;
  simulated?: boolean;
}
export type Alert = AlertInput & { id: string };

export interface OrganStatus {
  id: string;
  name: string;
  running: boolean;
  restarts: number;
  lastBeat: number | null;
  lastError: string | null;
  tasks: { name: string; lastRun: number | null; failures: number }[];
}

export interface Hub {
  bus: EventBus;
  notify(a: AlertInput): void;
  setState(key: string, snapshot: unknown): void;
  getState<T>(key: string): T | undefined;
  organs(): OrganStatus[];
}

interface Task {
  timer: ReturnType<typeof setTimeout> | null;
  lastRun: number | null;
  failures: number;
}

export abstract class Organ {
  abstract readonly id: string;
  abstract readonly name: string;
  abstract readonly description: string;
  readonly requires: string[] = [];
  readonly configSchema: Field[] = [];

  restarts = 0;
  lastBeat: number | null = null;
  lastError: string | null = null;
  running = false;

  private tasks = new Map<string, Task>();
  private unsubs: (() => void)[] = [];

  constructor(readonly hub: Hub) {}

  protected abstract onStart(): void | Promise<void>;
  protected onStop(): void | Promise<void> {}

  protected get log() {
    return logger(`organ:${this.id}`);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.onStart();
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const t of this.tasks.values()) if (t.timer) clearTimeout(t.timer);
    this.tasks.clear();
    for (const u of this.unsubs.splice(0)) u();
    await this.onStop();
  }

  /**
   * Supervised periodic task. `ms` may be a function so the interval can follow live settings.
   * A throwing task backs off 1s → 60s (doubling) and never overlaps itself.
   */
  protected every(name: string, ms: number | (() => number), fn: () => void | Promise<void>): void {
    const task: Task = { timer: null, lastRun: null, failures: 0 };
    this.tasks.set(name, task);
    const run = async () => {
      if (!this.running) return;
      let delay: number;
      try {
        await fn();
        task.lastRun = Date.now();
        task.failures = 0;
        this.lastBeat = task.lastRun;
        delay = typeof ms === "function" ? ms() : ms;
      } catch (e) {
        task.failures++;
        this.lastError = e instanceof Error ? e.message : String(e);
        this.log.warn(`task ${name} failed (#${task.failures})`, e);
        delay = Math.min(60_000, 1000 * 2 ** (task.failures - 1));
      }
      if (this.running) {
        task.timer = setTimeout(run, Math.max(50, delay));
        task.timer.unref?.();
      }
    };
    task.timer = setTimeout(run, 0);
    task.timer.unref?.();
  }

  /** Subscriptions are removed automatically on stop(). */
  protected subscribe<T = unknown>(topic: string, handler: Handler<T>): void {
    this.unsubs.push(this.hub.bus.on<T>(topic, handler));
  }

  status(): OrganStatus {
    return {
      id: this.id,
      name: this.name,
      running: this.running,
      restarts: this.restarts,
      lastBeat: this.lastBeat,
      lastError: this.lastError,
      tasks: [...this.tasks.entries()].map(([name, t]) => ({ name, lastRun: t.lastRun, failures: t.failures })),
    };
  }
}
