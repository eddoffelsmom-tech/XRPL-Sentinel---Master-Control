import { describe, expect, it } from "vitest";
import {
  classifyFeeds,
  evaluateBackup,
  evaluateDisk,
  evaluateLogStall,
  organTaskLevel,
  parseBackupMarker,
} from "../src/lib/sentinel/watchdog-logic";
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

describe("operational checks", () => {
  it("raises disk levels on relative or absolute low-space thresholds", () => {
    const thresholds = { warnFreePct: 15, downFreePct: 5, warnFreeBytes: 1024, downFreeBytes: 256 };
    expect(evaluateDisk(400, 10_000, thresholds).level).toBe("down");
    expect(evaluateDisk(2_000, 10_000, thresholds).level).toBe("ok");
  });

  it("detects log stalls and gives a missing file a startup grace period", () => {
    expect(evaluateLogStall({ nowMs: NOW, mtimeMs: null, uptimeS: 10, stallS: 60, newFileErrors: 0 }).level).toBe("ok");
    expect(evaluateLogStall({ nowMs: NOW, mtimeMs: NOW - 121_000, uptimeS: 180, stallS: 120, newFileErrors: 0 }).level).toBe("down");
    expect(evaluateLogStall({ nowMs: NOW, mtimeMs: NOW, uptimeS: 180, stallS: 120, newFileErrors: 1 }).level).toBe("down");
  });

  it("parses backup markers and warns when backups are due", () => {
    const marker = parseBackupMarker(JSON.stringify({ at: NOW - 8 * 86_400_000, file: "backup.tar" }));
    expect(marker?.file).toBe("backup.tar");
    expect(evaluateBackup(marker, NOW).status).toBe("due");
    expect(evaluateBackup(null, NOW).status).toBe("never");
  });
});
