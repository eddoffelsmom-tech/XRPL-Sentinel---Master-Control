import { logger } from "./logger";

export type Handler<T = unknown> = (payload: T) => void | Promise<void>;

/** Tiny in-process pub/sub. A throwing handler never breaks the publisher or other handlers. */
export class EventBus {
  private handlers = new Map<string, Set<Handler>>();
  private log = logger("bus");

  subscribe<T>(topic: string, handler: Handler<T>): () => void {
    let set = this.handlers.get(topic);
    if (!set) this.handlers.set(topic, (set = new Set()));
    set.add(handler as Handler);
    return () => {
      set!.delete(handler as Handler);
    };
  }

  publish<T>(topic: string, payload: T): void {
    const set = this.handlers.get(topic);
    if (!set) return;
    for (const h of [...set]) {
      try {
        const r = h(payload);
        if (r && typeof (r as Promise<void>).catch === "function") {
          (r as Promise<void>).catch((e) => this.log.error(`handler for '${topic}' rejected`, e));
        }
      } catch (e) {
        this.log.error(`handler for '${topic}' threw`, e);
      }
    }
  }

  listenerCount(topic: string): number {
    return this.handlers.get(topic)?.size ?? 0;
  }
}
