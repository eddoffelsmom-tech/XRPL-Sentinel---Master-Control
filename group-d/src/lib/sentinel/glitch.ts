/**
 * GlitchFilter — a condition must hold for `needed` consecutive ticks before it
 * is reported, and a single good tick clears it. Pure / I/O-free.
 */
export class GlitchFilter {
  private counts = new Map<string, number>();
  constructor(private readonly needed = 2) {}

  /** Feed one observation; returns true once the condition is confirmed. */
  observe(key: string, bad: boolean): boolean {
    if (!bad) {
      this.counts.delete(key);
      return false;
    }
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return n >= this.needed;
  }

  reset(key?: string): void {
    if (key) this.counts.delete(key);
    else this.counts.clear();
  }
}
