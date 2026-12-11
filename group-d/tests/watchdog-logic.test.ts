import { describe, expect, it } from "vitest";
import { GlitchFilter } from "../src/lib/sentinel/glitch";
import {
  evaluateBackup,
  evaluateDisk,
  evaluateLogStall,
  evaluateOrgan,
  parseBackupMarker,
  worst,
} from "../src/lib/sentinel/watchdog-logic";

const GB = 1024 ** 3;
const T = { warnFreePct: 10, critFreePct: 3, warnFreeBytes: 2 * GB, critFreeBytes: 0.5 * GB };

describe("evaluateDisk", () => {
  it("ok when plenty free", () => expect(evaluateDisk(500 * GB, 1000 * GB, T).level).toBe("ok"));
  it("warns on low percent", () => expect(evaluateDisk(80 * GB, 1000 * GB, T).level).toBe("warn"));
  it("crit on very low percent even on a huge disk", () => expect(evaluateDisk(20 * GB, 1000 * GB, T).level).toBe("crit"));
  it("crit on absolute floor on a small disk", () => expect(evaluateDisk(0.4 * GB, 20 * GB, T).level).toBe("crit"));
  it("warn on absolute floor", () => expect(evaluateDisk(1.5 * GB, 10 * GB, T).level).toBe("warn"));
  it("unknown size is a warning, not a crash", () => expect(evaluateDisk(0, 0, T).level).toBe("warn"));
});

describe("evaluateLogStall", () => {
  const base = { nowMs: 1_000_000_000, uptimeS: 3600, stallS: 300, newFileErrors: 0 };
  it("ok when fresh", () => expect(evaluateLogStall({ ...base, mtimeMs: base.nowMs - 30_000 }).level).toBe("ok"));
  it("warn when ageing", () => expect(evaluateLogStall({ ...base, mtimeMs: base.nowMs - 200_000 }).level).toBe("warn"));
  it("crit when stalled", () => expect(evaluateLogStall({ ...base, mtimeMs: base.nowMs - 400_000 }).level).toBe("crit"));
  it("crit on write errors regardless of mtime", () => expect(evaluateLogStall({ ...base, mtimeMs: base.nowMs, newFileErrors: 2 }).level).toBe("crit"));
  it("missing file: grace at startup, crit afterwards", () => {
    expect(evaluateLogStall({ ...base, mtimeMs: null, uptimeS: 10 }).level).toBe("ok");
    expect(evaluateLogStall({ ...base, mtimeMs: null }).level).toBe("crit");
  });
  it("clock moved backwards does not produce a negative age", () => {
    expect(evaluateLogStall({ ...base, mtimeMs: base.nowMs + 5000 }).ageS).toBe(0);
  });
});

describe("backup reminder", () => {
  const DAY = 86_400_000;
  const now = Date.parse("2026-06-15T00:00:00Z");
  it("never", () => expect(evaluateBackup(null, now, 7, 2).status).toBe("never"));
  it("ok / due / overdue boundaries", () => {
    expect(evaluateBackup({ at: now - 3 * DAY, file: "", bytes: 0 }, now, 7, 2).status).toBe("ok");
    expect(evaluateBackup({ at: now - 7 * DAY, file: "", bytes: 0 }, now, 7, 2).status).toBe("due");
    expect(evaluateBackup({ at: now - 14 * DAY, file: "", bytes: 0 }, now, 7, 2)).toMatchObject({ status: "overdue", level: "crit" });
  });
  it("future timestamp is tolerated", () => expect(evaluateBackup({ at: now + DAY, file: "", bytes: 0 }, now, 7, 2).level).toBe("ok"));
  it("parses the marker written by backup.mjs and rejects junk", () => {
    const m = parseBackupMarker(JSON.stringify({ at: "2026-06-01T00:00:00.000Z", dir: "/b/x", bytes: 12 }));
    expect(m).toEqual({ at: Date.parse("2026-06-01T00:00:00.000Z"), file: "/b/x", bytes: 12 });
    expect(parseBackupMarker("not json")).toBeNull();
    expect(parseBackupMarker(JSON.stringify({ at: "nope" }))).toBeNull();
    expect(parseBackupMarker(null)).toBeNull();
  });
});

describe("organs + rollup + glitch filter", () => {
  it("stale heartbeat is crit", () => expect(evaluateOrgan({ state: "running", lastBeat: 0 }, 300_000, 120).level).toBe("crit"));
  it("degraded is warn", () => expect(evaluateOrgan({ state: "degraded", lastBeat: 290_000 }, 300_000, 120).level).toBe("warn"));
  it("worst()", () => expect(worst(["ok", "crit", "warn"])).toBe("crit"));
  it("requires 2 consecutive bad ticks and resets on a good one", () => {
    const g = new GlitchFilter(2);
    expect(g.observe("k", true)).toBe(false);
    expect(g.observe("k", false)).toBe(false);
    expect(g.observe("k", true)).toBe(false);
    expect(g.observe("k", true)).toBe(true);
  });
});
