import { describe, expect, it } from "vitest";
import { CSV_COLUMNS, csvCell, csvHeader, csvRow, exportFilename, guardFormula, parseExportQuery, type RecordRow } from "../src/lib/sentinel/records-csv";

const q = (s: string) => parseExportQuery(new URLSearchParams(s));
const row = (o: Partial<RecordRow> = {}): RecordRow => ({
  id: 7,
  ts: new Date("2025-03-01T10:00:00Z"),
  slot: "main",
  network: "mainnet",
  status: "executed",
  side: "buy",
  recipe: "swap",
  origin: "manual",
  xrp: "100.000000",
  quoteAsset: "RLUSD",
  quoteAmount: "55.50000000",
  price: "0.55500000",
  feeXrp: "0.000012",
  txHash: "ab".repeat(32),
  detail: "ok",
  ...o,
});

describe("parseExportQuery", () => {
  it("requires a slot", () => expect(() => q("")).toThrow(/slot is required/));
  it("accepts * and rejects bad slot names (injection / traversal)", () => {
    expect(q("slot=*").slot).toBe("*");
    for (const bad of ["a b", "../x", "x;drop", "a".repeat(65), "'"]) expect(() => q(`slot=${encodeURIComponent(bad)}`)).toThrow();
  });
  it("tax defaults to mainnet, audit to any", () => {
    expect(q("slot=a").network).toBe("mainnet");
    expect(q("slot=a&kind=audit").network).toBe("any");
    expect(q("slot=a&kind=tax&network=any").network).toBe("any");
  });
  it("year → [Jan 1, next Jan 1) UTC", () => {
    const r = q("slot=a&year=2025");
    expect(r.from!.toISOString()).toBe("2025-01-01T00:00:00.000Z");
    expect(r.to!.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });
  it("bare 'to' date is inclusive of that day", () => {
    expect(q("slot=a&from=2025-03-01&to=2025-03-31").to!.toISOString()).toBe("2025-04-01T00:00:00.000Z");
  });
  it("rejects bad dates, bad kind, bad network, inverted ranges", () => {
    for (const s of ["from=2025-02-30", "from=garbage", "kind=x", "network=ethereum", "year=25", "from=2025-05-01&to=2025-04-01"]) {
      expect(() => q(`slot=a&${s}`)).toThrow();
    }
  });
});

describe("csv safety", () => {
  it("quotes commas, quotes and newlines", () => {
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
  });
  it("neutralises spreadsheet formulas in text cells", () => {
    for (const f of ["=1+1", "+cmd", "-2+3", "@SUM(A1)", "\tx", "\rx"]) expect(guardFormula(f).startsWith("'")).toBe(true);
    expect(guardFormula("normal")).toBe("normal");
  });
  it("row has exactly the header's columns and keeps the numeric strings exact", () => {
    const line = csvRow(row());
    expect(line.endsWith("\r\n")).toBe(true);
    expect(line).toContain(",100.000000,");
    expect(line).toContain(",0.555");
    expect(csvHeader().trim().split(",")).toHaveLength(CSV_COLUMNS.length);
    expect(line.trim().split(",")).toHaveLength(CSV_COLUMNS.length);
  });
  it("marks simulated rows and uppercases tx hashes", () => {
    expect(csvRow(row({ status: "simulated" }))).toContain(",true,");
    expect(csvRow(row())).toContain("AB".repeat(32));
  });
  it("neutralises a hostile note, redacts secrets in it, and drops non-numeric 'numbers'", () => {
    const line = csvRow(row({ detail: '=HYPERLINK("x")', xrp: "1e9;DROP", feeXrp: null }));
    expect(line).toContain(`"'=HYPERLINK(""x"")"`);
    expect(line).not.toContain("DROP");
    const leaked = csvRow(row({ detail: "seed sEdTM1uXHVLiHDn1sSz5Hk7ZxRoPiK3" }));
    expect(leaked).not.toContain("sEdTM1");
    expect(leaked).toContain(row().txHash!.toUpperCase());
  });
  it("filename is filesystem-safe", () => {
    expect(exportFilename(q("slot=main&year=2025"))).toBe("sentinel-tax-main-2025-01-01_2025-12-31.csv");
    expect(exportFilename(q("slot=*&kind=audit"), new Date("2026-02-03T00:00:00Z"))).toBe("sentinel-audit-all-slots-2026-02-03.csv");
  });
});
