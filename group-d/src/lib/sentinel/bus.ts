import { logger } from "./logger";

const log = logger("bus");

export type Handler<T = unknown> = (payload: T) => void | Promise<void>;

/** Tiny in-process pub/sub. A throwing handler never affects other handlers. */
export class EventBus {
  private handlers = new Map<string, Set<Handler>>();

  on<T = unknown>(topic: string, handler: Handler<T>): () => void {
    let set = this.handlers.get(topic);
    if (!set) this.handlers.set(topic, (set = new Set()));
    set.add(handler as Handler);
    return () => {
      set?.delete(handler as Handler);
    };
  }

  emit<T = unknown>(topic: string, payload: T): void {
    for (const h of [...(this.handlers.get(topic) ?? [])]) {
      try {
        const r = h(payload);
        if (r && typeof (r as Promise<void>).catch === "function") {
          (r as Promise<void>).catch((e) => log.error(`async handler for '${topic}' failed`, e));
        }
      } catch (e) {
        log.error(`handler for '${topic}' failed`, e);
      }
    }
  }

  listenerCount(topic: string): number {
    return this.handlers.get(topic)?.size ?? 0;
  }
}
