import { describe, expect, it } from "vitest";
import { auditCsv } from "../src/lib/sentinel/audit-export";

describe("read-only audit CSV export", () => {
  it("redacts secrets and guards spreadsheet formulas", () => {
    const csv = auditCsv([
      {
        id: 1,
        ts: new Date("2026-01-01T00:00:00.000Z"),
        event: "=formula",
        network: "testnet",
        xrp: 0,
        intent: { api_key: "never-export-this" },
        decision: { result: "blocked" },
      },
    ]);
    expect(csv).toContain("'=formula");
    expect(csv).not.toContain("never-export-this");
  });
});
