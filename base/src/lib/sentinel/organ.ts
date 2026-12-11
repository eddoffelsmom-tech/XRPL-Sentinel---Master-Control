import { logger } from "./log";
import { redactText } from "./redact";
import type { EventBus, Handler } from "./eventbus";
import type { AlertInput } from "./store";

/** Declarative config field (drives auto-generated forms later; mirrors the Python `Field` tuples). */
export interface Field {
  key: string;
  label: string;
  type: "number" | "text" | "bool";
  default: unknown;
  min?: number;
  max?: number;
  help?: string;
}

/** The narrow surface organs get from the Hub (organs never import the Hub class). */
export interface HubApi {
  bus: EventBus;
  notify(alert: AlertInput): Promise<void>;
  /** Publish an immutable snapshot for the web/UI layer to read. */
  setState(key: string, value: unknown): void;
  getState<T = unknown>(key: string): T | undefined;
  organs(): Organ[];
}

export interface TaskHealth {
  name: string;
  intervalMs: number;
  lastBeat: number;
  restarts: number;
  lastError: string | null;
  state: "running" | "backoff" | "stopped";
}

/**
 * Organ — one supervised unit. Subclasses implement onStart/onStop and use
 * `every()` for supervised periodic tasks (exponential backoff on failure,
 * heartbeats visible to the Watchdog) and `subscribe()` for auto-cleaned bus handlers.
 */
export abstract class Organ {
  abstract readonly id: string;
  abstract readonly name: string;
  abstract readonly description: string;
  readonly requires: string[] = [];
  readonly configSchema: Field[] = [];

  protected hub!: HubApi;
  protected stopped = true;
  private unsubs: (() => void)[] = [];
  private wake: (() => void)[] = [];
  readonly tasks = new Map<string, TaskHealth>();

  protected get log() {
    return logger(this.id);
  }

  attach(hub: HubApi) {
    this.hub = hub;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.onStart();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake.splice(0).forEach((w) => w());
    this.unsubs.splice(0).forEach((u) => u());
    await this.onStop();
    for (const t of this.tasks.values()) t.state = "stopped";
  }

  protected abstract onStart(): Promise<void>;
  protected async onStop(): Promise<void> {}

  protected subscribe<T>(topic: string, handler: Handler<T>) {
    this.unsubs.push(this.hub.bus.subscribe(topic, handler));
  }

  /** Interruptible sleep: stop() wakes every sleeper immediately. */
  private sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.wake = this.wake.filter((w) => w !== finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.wake.push(finish);
    });
  }

  /** Run `fn` forever every `intervalMs`, restarting with backoff (1s → 60s) when it throws. */
  protected every(name: string, intervalMs: number | (() => number), fn: () => Promise<void>) {
    const base = typeof intervalMs === "function" ? intervalMs() : intervalMs;
    const task: TaskHealth = { name, intervalMs: base, lastBeat: Date.now(), restarts: 0, lastError: null, state: "running" };
    this.tasks.set(name, task);
    const loop = async () => {
      let backoff = 1000;
      while (!this.stopped) {
        const t0 = Date.now();
        try {
          await fn();
          task.lastBeat = Date.now();
          task.state = "running";
          task.lastError = null;
          backoff = 1000;
        } catch (e) {
          task.restarts++;
          task.state = "backoff";
          task.lastError = redactText(e instanceof Error ? e.message : String(e)).slice(0, 300);
          this.log.warn(`task ${name} failed (restart #${task.restarts}, backoff ${backoff}ms): ${task.lastError}`);
          await this.sleep(backoff);
          backoff = Math.min(backoff * 2, 60_000);
          continue;
        }
        const every = typeof intervalMs === "function" ? intervalMs() : intervalMs;
        task.intervalMs = every;
        await this.sleep(Math.max(50, every - (Date.now() - t0)));
      }
      task.state = "stopped";
    };
    void loop();
  }
}
