import { describe, expect, it } from "vitest";
import {
  currencyLabel,
  deriveContext,
  isoWeekStart,
  normalizeTitle,
  normalizeUrl,
  parseFeed,
  planEvents,
  predictabilityFrom,
  scoreRelevance,
  titleHash,
  urlHash,
} from "@/lib/sentinel/briefing-math";
import type { LearnerSnapshot } from "@/lib/sentinel/types";

const NOW = Date.UTC(2026, 0, 14, 12, 0, 0); // a Wednesday

describe("feed parsing", () => {
  it("parses RSS with CDATA, entities and html in descriptions", () => {
    const xml = `<rss><channel><item>
      <title><![CDATA[XRP Ledger &amp; RLUSD: new amendment]]></title>
      <link>https://example.com/a?utm_source=x</link>
      <pubDate>Wed, 14 Jan 2026 10:00:00 GMT</pubDate>
      <description><![CDATA[<p>Validators vote &#8212; soon</p>]]></description>
    </item></channel></rss>`;
    const [i] = parseFeed(xml);
    expect(i.title).toBe("XRP Ledger & RLUSD: new amendment");
    expect(i.summary).toBe("Validators vote — soon");
    expect(i.publishedAt).toBe(Date.UTC(2026, 0, 14, 10));
  });
  it("parses Atom and skips entries without http(s) links or titles", () => {
    const xml = `<feed><entry><title>Hello</title><link href="https://e.com/x"/><updated>2026-01-01T00:00:00Z</updated></entry>
      <entry><title>No link</title></entry><entry><link href="javascript:1"/><title>Bad</title></entry></feed>`;
    const items = parseFeed(xml);
    expect(items).toHaveLength(1);
    expect(items[0].url).toBe("https://e.com/x");
  });
});

describe("dedupe hashing", () => {
  it("treats tracking params, www, fragments, trailing slashes and param order as the same URL", () => {
    const a = "https://www.Example.com/news/xrp/?utm_source=tw&b=2&a=1#top";
    const b = "https://example.com/news/xrp?a=1&b=2&fbclid=zzz";
    expect(normalizeUrl(a)).toBe(normalizeUrl(b));
    expect(urlHash(a)).toBe(urlHash(b));
  });
  it("keeps genuinely different URLs apart", () => {
    expect(urlHash("https://e.com/a?id=1")).not.toBe(urlHash("https://e.com/a?id=2"));
  });
  it("hashes syndicated titles identically regardless of case/punctuation", () => {
    expect(titleHash("SEC Drops XRP Case!")).toBe(titleHash("sec drops  xrp case"));
    expect(normalizeTitle("Café—Ledger")).toBe("cafe ledger".replace("cafe", "cafe"));
  });
});

describe("relevance", () => {
  const item = (title: string, summary = "", publishedAt: number | null = NOW - 3_600_000) => ({ title, summary, publishedAt });
  const ctxHeld = { held: ["XRP"], fromAlerts: [], fromAudit: [], watch: [] };
  const ctxWatch = { held: [], fromAlerts: [], fromAudit: [], watch: ["XRP"] };

  it("ranks held assets above watchlist and ignores unrelated news", () => {
    const held = scoreRelevance(item("XRP Ledger validators approve amendment"), ctxHeld, NOW);
    const watch = scoreRelevance(item("XRP Ledger validators approve amendment"), ctxWatch, NOW);
    expect(held.score).toBeGreaterThan(watch.score);
    expect(held.reasons.join()).toContain("XRP (held)");
    expect(scoreRelevance(item("Cat video goes viral"), ctxHeld, NOW).score).toBe(0);
  });
  it("topic keywords alone never create relevance", () => {
    expect(scoreRelevance(item("Exchange hacked, funds stolen"), ctxHeld, NOW).score).toBe(0);
  });
  it("uses alert/audit context and decays with age", () => {
    const ctx = { held: [], fromAlerts: ["SOLO"], fromAudit: [], watch: [] };
    const fresh = scoreRelevance(item("Sologenic SOLO listing announced"), ctx, NOW);
    const old = scoreRelevance(item("Sologenic SOLO listing announced", "", NOW - 10 * 86_400_000), ctx, NOW);
    expect(fresh.score).toBeGreaterThan(old.score);
    expect(fresh.score).toBeGreaterThan(0);
  });
  it("discounts hype wording", () => {
    const calm = scoreRelevance(item("XRP outage resolved"), ctxHeld, NOW);
    const hype = scoreRelevance(item("XRP to the moon after outage"), ctxHeld, NOW);
    expect(hype.score).toBeLessThan(calm.score);
    expect(hype.reasons.join()).toContain("hype");
  });
  it("derives context from holdings, alerts and the audit log", () => {
    const c = deriveContext({
      held: [{ currency: "524C555344000000000000000000000000000000", amount: 5 }, { currency: "USD", amount: 0 }],
      watch: ["xrp"],
      alerts: [{ source: "radar", kind: "gap", title: "x" }, { source: "scanner", kind: "spread_blowout", title: "y", meta: { symbol: "SOLO" } }],
      audit: [{ network: "testnet", side: "buy" }],
    });
    expect(c.held).toEqual(["RLUSD"]);
    expect(c.fromAlerts).toEqual(expect.arrayContaining(["XRP", "SOLO"]));
    expect(c.fromAudit).toEqual(["XRP"]);
    expect(c.assets).toEqual(expect.arrayContaining(["RLUSD", "XRP", "SOLO"]));
    expect(currencyLabel("534F4C4F00000000000000000000000000000000")).toBe("SOLO");
  });
});

describe("reminders", () => {
  it("plans a retrain reminder keyed to the last model and a weekly backup reminder", () => {
    const last = NOW - 2 * 86_400_000;
    const ev = planEvents(NOW, { lastModelAt: last, retrainDays: 7, backupDays: 7, calendar: [{ title: "Amendment vote", at: "2026-02-01T00:00:00Z" }, { title: "bad", at: "nope" }] });
    expect(ev.map((e) => e.kind)).toEqual(["retrain_reminder", "backup_reminder", "calendar"]);
    expect(ev[0].dueAt).toBe(last + 7 * 86_400_000);
    expect(ev[0].dedupeKey).toBe(`retrain:after:${last}`);
    expect(ev[1].dueAt).toBe(isoWeekStart(NOW) + 7 * 86_400_000);
    expect(new Date(isoWeekStart(NOW)).getUTCDay()).toBe(1);
  });
  it("a new model changes the dedupe key so the old reminder is superseded", () => {
    const a = planEvents(NOW, { lastModelAt: 1, retrainDays: 7, backupDays: 7, calendar: [] })[0];
    const b = planEvents(NOW, { lastModelAt: 2, retrainDays: 7, backupDays: 7, calendar: [] })[0];
    expect(a.dedupeKey).not.toBe(b.dedupeKey);
  });
});

describe("predictability attachment", () => {
  const base = (over: Partial<LearnerSnapshot>): LearnerSnapshot => ({
    asOf: NOW,
    status: "ok",
    gateOpen: true,
    active: { id: 1, version: 3, createdAt: NOW, status: "active", gatePasses: true, trainN: 200, oosN: 150, selectedN: 60, hitRate: 0.7, wilsonLow: 0.58, baseline: 0.5, brier: 0.2, folds: 6, note: "" },
    versions: [],
    data: { labelled: 200, unresolved: 3, lastTrainAt: NOW, lastTrainNote: "ok" },
    shadow: [],
    latest: { predictionId: 9, ts: NOW - 30_000, probability: 0.71, decision: "passed", reason: "p>=threshold" },
    threshold: 0.55,
    ...over,
  });
  it("surfaces probability, n and walk-forward hit rate when the gate is open and the call passed", () => {
    const p = predictabilityFrom(base({}), NOW);
    expect(p).toMatchObject({ state: "ready", probability: 0.71, n: 60, wfHitRate: 0.7, modelVersion: 3 });
  });
  it("never surfaces a probability while the gate is closed", () => {
    const p = predictabilityFrom(base({ gateOpen: false }), NOW);
    expect(p.state).toBe("quiet");
    expect(p.probability).toBeNull();
    expect(p.rawProbability).toBe(0.71);
  });
  it("goes stale, handles quiet calls and missing models", () => {
    expect(predictabilityFrom(base({ latest: { predictionId: 1, ts: NOW - 3_600_000, probability: 0.9, decision: "passed", reason: "" } }), NOW).state).toBe("stale");
    expect(predictabilityFrom(base({ latest: { predictionId: 1, ts: NOW, probability: 0.4, decision: "quiet", reason: "below_threshold" } }), NOW)).toMatchObject({ state: "quiet", probability: null });
    expect(predictabilityFrom(base({ active: null }), NOW).state).toBe("no_model");
    expect(predictabilityFrom(undefined, NOW).state).toBe("no_model");
  });
});
