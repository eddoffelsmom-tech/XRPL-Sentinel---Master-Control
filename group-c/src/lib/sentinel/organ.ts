import type { EventBus, Handler } from "./event-bus";
import { logger, type Logger } from "./logger";
import type { Alert, AlertInput, Field, OrganInfo, TaskInfo } from "./types";

export interface HubApi {
  bus: EventBus;
  notify(a: AlertInput): Promise<Alert | null>;
  setState(key: string, snapshot: unknown): void;
  getState<T>(key: string): T | undefined;
  organs(): OrganInfo[];
  heartbeat(organId: string, status: string, detail?: string): void;
}

const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;

/** Exponential backoff 1s → 60s. Exported for tests. */
export function backoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * 2 ** (failures - 1));
}

interface Task extends TaskInfo {
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Base class for background workers. Subclasses use `every()` for supervised
 * periodic work and `subscribe()` for bus topics; both are torn down by `stop()`.
 */
export abstract class Organ {
  abstract readonly id: string;
  abstract readonly name: string;
  abstract readonly description: string;
  readonly requires: string[] = [];
  readonly configSchema: Field[] = [];

  protected log: Logger;
  private running = false;
  private tasks: Task[] = [];
  private unsubs: Array<() => void> = [];
  private lastBeat: number | null = null;
  private restarts = 0;
  private lastHbDb = 0;

  constructor(readonly hub: HubApi) {
    this.log = logger(this.constructor.name.toLowerCase());
  }

  protected abstract onStart(): void | Promise<void>;
  protected onStop(): void | Promise<void> {}

  get isRunning() {
    return this.running;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    try {
      await this.onStart();
    } catch (e) {
      this.log.error("onStart failed", e);
      this.restarts++;
    }
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    for (const t of this.tasks) if (t.timer) clearTimeout(t.timer);
    this.tasks = [];
    for (const u of this.unsubs) u();
    this.unsubs = [];
    try {
      await this.onStop();
    } catch (e) {
      this.log.error("onStop failed", e);
    }
  }

  protected subscribe<T>(topic: string, handler: Handler<T>) {
    this.unsubs.push(this.hub.bus.subscribe(topic, handler));
  }

  /** Supervised periodic task. `interval` may be a function so settings changes apply live. */
  protected every(name: string, interval: number | (() => number), fn: () => Promise<void> | void, initialDelayMs = 250) {
    const task: Task = { name, lastRunAt: null, lastOk: null, failures: 0, lastError: null, timer: null };
    this.tasks.push(task);
    const nextInterval = () => (typeof interval === "function" ? interval() : interval);

    const schedule = (ms: number) => {
      if (!this.running) return;
      task.timer = setTimeout(run, ms);
      task.timer.unref?.();
    };
    const run = async () => {
      if (!this.running) return;
      let delay: number;
      try {
        await fn();
        task.failures = 0;
        task.lastOk = true;
        task.lastError = null;
        delay = nextInterval();
        this.beat("ok");
      } catch (e) {
        task.failures++;
        task.lastOk = false;
        task.lastError = e instanceof Error ? e.message : String(e);
        this.restarts++;
        this.log.error(`task '${name}' failed (#${task.failures})`, e);
        delay = Math.max(backoffMs(task.failures), 0);
        this.beat("degraded", `${name}: ${task.lastError}`);
      }
      task.lastRunAt = Date.now();
      schedule(delay);
    };
    schedule(initialDelayMs);
  }

  private beat(status: string, detail = "") {
    this.lastBeat = Date.now();
    // persist at most once a minute unless degraded
    if (status !== "ok" || this.lastBeat - this.lastHbDb > 60_000) {
      this.lastHbDb = this.lastBeat;
      this.hub.heartbeat(this.id, status, detail);
    }
  }

  info(): OrganInfo {
    const failing = this.tasks.some((t) => t.lastOk === false);
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      requires: this.requires,
      status: !this.running ? "stopped" : failing ? "degraded" : this.lastBeat ? "running" : "idle",
      lastBeat: this.lastBeat,
      restarts: this.restarts,
      tasks: this.tasks.map(({ timer: _t, ...rest }) => rest),
    };
  }
}
