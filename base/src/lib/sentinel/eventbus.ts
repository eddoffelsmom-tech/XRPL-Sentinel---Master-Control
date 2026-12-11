import { logger } from "./log";

const log = logger("bus");

export type Handler<T = unknown> = (payload: T) => void | Promise<void>;

/** Tiny in-process pub/sub. A throwing handler never breaks the publisher. */
export class EventBus {
  private handlers = new Map<string, Set<Handler>>();

  subscribe<T>(topic: string, handler: Handler<T>): () => void {
    const set = this.handlers.get(topic) ?? new Set();
    set.add(handler as Handler);
    this.handlers.set(topic, set);
    return () => set.delete(handler as Handler);
  }

  publish<T>(topic: string, payload: T): void {
    for (const h of this.handlers.get(topic) ?? []) {
      try {
        const r = h(payload);
        if (r instanceof Promise) r.catch((e) => log.warn(`handler for ${topic} failed: ${String(e)}`));
      } catch (e) {
        log.warn(`handler for ${topic} failed: ${String(e)}`);
      }
    }
  }
}
