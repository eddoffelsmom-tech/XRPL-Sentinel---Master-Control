/**
 * GlitchFilter — price sanity check. A tick that jumps more than `maxJumpPct`
 * from the last accepted value is quarantined; it is accepted only if the NEXT
 * tick agrees with it (two-tick confirmation), otherwise it is discarded.
 * Prevents one bad print from creating a phantom "lead" alert.
 */
export class GlitchFilter {
  private last: number | null = null;
  private candidate: number | null = null;
  rejected = 0;

  constructor(private readonly maxJumpPct: number) {}

  /** Returns the accepted price, or null if this tick was rejected/quarantined. */
  push(price: number): number | null {
    if (!Number.isFinite(price) || price <= 0) {
      this.rejected++;
      return null;
    }
    if (this.last === null) {
      this.last = price;
      return price;
    }
    const jump = (p: number, ref: number) => (Math.abs(p - ref) / ref) * 100;
    if (jump(price, this.last) <= this.maxJumpPct) {
      this.last = price;
      this.candidate = null;
      return price;
    }
    // big jump: needs confirmation by a second nearby print
    if (this.candidate !== null && jump(price, this.candidate) <= this.maxJumpPct / 2) {
      this.last = price;
      this.candidate = null;
      return price;
    }
    this.candidate = price;
    this.rejected++;
    return null;
  }

  get lastAccepted(): number | null {
    return this.last;
  }
}
