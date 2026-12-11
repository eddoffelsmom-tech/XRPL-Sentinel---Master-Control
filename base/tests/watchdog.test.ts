import { describe, expect, it } from "vitest";
import { classifyFeeds, organTaskLevel } from "../src/lib/sentinel/watchdog-logic";
import type { FeedHealth } from "../src/lib/sentinel/types";

const NOW = 1_000_000;
const healthy = (): FeedHealth => ({
  mode: "live",
  cex: { lastOkAt: NOW - 1000, lastChangeAt: NOW - 2000, lastError: null, source: "kraken", consecutiveErrors: 0 },
  dex: { lastOkAt: NOW - 1000, lastChangeAt: NOW - 2000, ledgerIndex: 5, ledgerAdvancedAt: NOW - 2000, lastError: null, server: "s1", consecutiveErrors: 0 },
  glitchRejected: 0,
});

describe("classifyFeeds", () => {
  it("healthy", () => {
    const r = classifyFeeds(healthy(), NOW);
    expect(r.cex.code).toBe("ok");
    expect(r.dex.code).toBe("ok");
  });
  it("CEX unreachable vs frozen are different", () => {
    const a = healthy(); a.cex.lastOkAt = NOW - 60_000; a.cex.lastError = "boom";
    expect(classifyFeeds(a, NOW).cex.code).toBe("unreachable");
    const b = healthy(); b.cex.lastChangeAt = NOW - 200_000;
    expect(classifyFeeds(b, NOW).cex.code).toBe("frozen");
  });
  it("stalled XRPL ledger is NOT reported as a quiet market", () => {
    const h = healthy(); h.dex.ledgerAdvancedAt = NOW - 60_000; h.dex.lastChangeAt = NOW - 60_000;
    expect(classifyFeeds(h, NOW).dex.code).toBe("ledger_stalled");
  });
  it("advancing ledgers with an unchanged book = quiet, still ok", () => {
    const h = healthy(); h.dex.lastChangeAt = NOW - 400_000;
    const d = classifyFeeds(h, NOW).dex;
    expect(d.code).toBe("quiet");
    expect(d.level).toBe("ok");
  });
  it("never-seen feeds are down, not ok", () => {
    const h = healthy(); h.cex.lastOkAt = null; h.dex.lastOkAt = null;
    const r = classifyFeeds(h, NOW);
    expect(r.cex.level).toBe("down");
    expect(r.dex.level).toBe("down");
  });
});

describe("organTaskLevel", () => {
  it("flags missing heartbeats and backoff", () => {
    expect(organTaskLevel({ intervalMs: 3000, lastBeat: NOW - 1000, restarts: 0, state: "running" }, NOW).level).toBe("ok");
    expect(organTaskLevel({ intervalMs: 3000, lastBeat: NOW - 120_000, restarts: 0, state: "running" }, NOW).level).toBe("warn");
    expect(organTaskLevel({ intervalMs: 3000, lastBeat: NOW, restarts: 2, state: "backoff" }, NOW).level).toBe("warn");
  });
});
