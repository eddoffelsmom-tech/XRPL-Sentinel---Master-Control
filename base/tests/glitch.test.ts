import { describe, expect, it } from "vitest";
import { GlitchFilter } from "../src/lib/sentinel/glitch";

describe("GlitchFilter", () => {
  it("accepts normal ticks", () => {
    const g = new GlitchFilter(5);
    expect(g.push(100)).toBe(100);
    expect(g.push(101)).toBe(101);
  });
  it("quarantines a single wild print and recovers", () => {
    const g = new GlitchFilter(5);
    g.push(100);
    expect(g.push(150)).toBeNull();
    expect(g.push(100.5)).toBe(100.5);
    expect(g.rejected).toBe(1);
  });
  it("accepts a real regime change once confirmed by a second print", () => {
    const g = new GlitchFilter(5);
    g.push(100);
    expect(g.push(120)).toBeNull();
    expect(g.push(120.5)).toBe(120.5);
  });
  it("rejects NaN, zero, negative", () => {
    const g = new GlitchFilter(5);
    g.push(100);
    for (const v of [NaN, 0, -3, Infinity]) expect(g.push(v)).toBeNull();
  });
});
