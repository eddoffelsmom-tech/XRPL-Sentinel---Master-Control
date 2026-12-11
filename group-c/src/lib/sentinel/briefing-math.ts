/** Pure briefing logic: feed parsing, dedupe hashing, relevance, reminders, predictability. */
import { createHash } from "node:crypto";
import type { LearnerSnapshot, Predictability } from "./types";

/* ───────── feed parsing ───────── */

export interface RawItem {
  title: string;
  url: string;
  summary: string;
  publishedAt: number | null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

export function decodeText(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : null;
}

export function parseFeed(xml: string): RawItem[] {
  const blocks = [...xml.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  const out: RawItem[] = [];
  for (const b of blocks) {
    const title = decodeText(tag(b, "title") ?? "");
    let url = decodeText(tag(b, "link") ?? "");
    if (!url) {
      const href = b.match(/<link[^>]*\shref=["']([^"']+)["']/i);
      url = href ? decodeText(href[1]) : "";
    }
    if (!url) url = decodeText(tag(b, "guid") ?? "");
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const dateStr = tag(b, "pubDate") ?? tag(b, "published") ?? tag(b, "updated") ?? tag(b, "dc:date");
    const ts = dateStr ? Date.parse(decodeText(dateStr)) : NaN;
    const summary = decodeText(tag(b, "description") ?? tag(b, "summary") ?? tag(b, "content:encoded") ?? "").slice(0, 600);
    out.push({ title, url, summary, publishedAt: Number.isFinite(ts) ? ts : null });
  }
  return out;
}

/* ───────── dedupe ───────── */

const TRACKING = /^(utm_|fbclid$|gclid$|mc_|ref$|ref_|cmpid$|source$|cid$|ito$)/i;

export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = "";
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
    const keep = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
    u.search = "";
    for (const [k, v] of keep) u.searchParams.append(k, v);
    u.pathname = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.hostname}${u.pathname === "/" ? "" : u.pathname}${u.search}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function normalizeTitle(t: string): string {
  return t
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const urlHash = (u: string) => sha(normalizeUrl(u));
export const titleHash = (t: string) => sha(normalizeTitle(t));

/* ───────── context + relevance ───────── */

const GENERIC = new Set(["USD", "EUR", "GBP", "JPY", "AUD", "CAD"]);
const ALIASES: Record<string, string[]> = {
  XRP: ["xrp", "xrpl", "ripple", "xrp ledger"],
  RLUSD: ["rlusd", "ripple usd"],
  BTC: ["btc", "bitcoin"],
  ETH: ["eth", "ethereum"],
  SOLO: ["solo", "sologenic"],
};

export function currencyLabel(code: string): string {
  if (/^[0-9A-F]{40}$/i.test(code)) {
    const txt = Buffer.from(code, "hex").toString("utf8").replace(/\0+$/g, "");
    return /^[\x20-\x7e]+$/.test(txt) ? txt : code.slice(0, 8);
  }
  return code;
}

export function keywordsFor(symbol: string): string[] {
  const s = symbol.toUpperCase();
  if (ALIASES[s]) return ALIASES[s];
  if (GENERIC.has(s) || s.length < 3) return [];
  return [s.toLowerCase()];
}

export interface ContextInput {
  held: Array<{ currency: string; amount?: number }>;
  watch: string[];
  alerts: Array<{ source: string; kind: string; title: string; meta?: Record<string, unknown> | null }>;
  /** Rows from the append-only trade log (every intent is XRP-denominated). */
  audit: Array<{ network: string; side: string }>;
}
export interface Context {
  assets: string[];
  held: string[];
  fromAlerts: string[];
  fromAudit: string[];
  watch: string[];
}

export function deriveContext(i: ContextInput): Context {
  const up = (xs: string[]) => [...new Set(xs.map((x) => x.toUpperCase()))].filter(Boolean);
  const held = up(i.held.filter((h) => (h.amount ?? 1) > 0).map((h) => currencyLabel(h.currency)));
  const fromAlerts: string[] = [];
  for (const a of i.alerts) {
    if (a.source === "radar") fromAlerts.push("XRP", "RLUSD");
    const sym = a.meta && typeof a.meta.symbol === "string" ? a.meta.symbol : null;
    if (sym) fromAlerts.push(sym);
  }
  const fromAudit = i.audit.length ? ["XRP"] : [];
  const watch = up(i.watch);
  return {
    assets: up([...held, ...fromAlerts, ...fromAudit, ...watch]),
    held,
    fromAlerts: up(fromAlerts),
    fromAudit,
    watch,
  };
}

const TOPICS: Array<[RegExp, number, string]> = [
  [/\b(hack(?:ed|s)?|exploit(?:ed)?|breach|stolen|drain(?:ed)?)\b/i, 1.5, "security incident"],
  [/\b(de-?peg(?:ged|s)?|stablecoin)\b/i, 1.0, "stablecoin"],
  [/\b(sec|lawsuit|court|ruling|settlement|regulat\w*)\b/i, 1.0, "regulatory"],
  [/\b(etf|approval|approved)\b/i, 0.8, "ETF/approval"],
  [/\b(outage|halt(?:ed)?|downtime|stalled)\b/i, 1.0, "outage"],
  [/\b(amendment|rippled|validators?|unl)\b/i, 1.2, "XRPL protocol"],
  [/\b(delist\w*|listing)\b/i, 0.8, "listing"],
];
const HYPE = /\b(moon|to the moon|skyrocket\w*|explod\w*|100x|price prediction|will hit \$|soar\w*|parabolic)\b/i;

export interface Relevance {
  score: number; // 0..1
  reasons: string[];
}

export function scoreRelevance(
  item: { title: string; summary: string; publishedAt: number | null },
  ctx: Pick<Context, "held" | "fromAlerts" | "fromAudit" | "watch">,
  now: number,
): Relevance {
  const title = item.title.toLowerCase();
  const body = item.summary.toLowerCase();
  const mentions = (kw: string) => {
    const re = new RegExp(`(^|[^a-z0-9])${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i");
    return (re.test(title) ? 1 : 0) || (re.test(body) ? 0.5 : 0);
  };
  const reasons: string[] = [];
  let raw = 0;

  const seen = new Set<string>();
  const tiers: Array<[string[], number, string]> = [
    [ctx.held, 3, "held"],
    [ctx.fromAlerts, 1.5, "recent alert"],
    [ctx.fromAudit, 1.5, "recent trade audit"],
    [ctx.watch, 1, "watchlist"],
  ];
  for (const [syms, weight, label] of tiers) {
    for (const sym of syms) {
      if (seen.has(sym)) continue;
      const m = Math.max(0, ...keywordsFor(sym).map(mentions));
      if (m > 0) {
        seen.add(sym);
        raw += weight * m;
        reasons.push(`${sym} (${label})`);
      }
    }
  }
  // Topic keywords only matter if the story is already about something we care about.
  if (raw > 0) {
    for (const [re, w, label] of TOPICS) {
      if (re.test(item.title) || re.test(item.summary)) {
        raw += w;
        reasons.push(label);
      }
    }
  }
  if (HYPE.test(item.title)) {
    raw *= 0.5;
    reasons.push("hype wording discounted");
  }
  const ageH = item.publishedAt ? Math.max(0, (now - item.publishedAt) / 3_600_000) : null;
  const decay = ageH === null ? 0.7 : Math.max(0.1, Math.pow(0.5, ageH / 48));
  const score = (1 - Math.exp(-(raw * decay) / 3));
  return { score: Math.round(score * 1000) / 1000, reasons };
}

/* ───────── reminders ───────── */

export interface PlannedEvent {
  dedupeKey: string;
  kind: "calendar" | "retrain_reminder" | "backup_reminder";
  title: string;
  dueAt: number;
}

export function isoWeekStart(now: number): number {
  const d = new Date(now);
  const day = (d.getUTCDay() + 6) % 7; // Monday=0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}

export function planEvents(
  now: number,
  o: {
    lastModelAt: number | null;
    retrainDays: number;
    backupDays: number;
    calendar: Array<{ title: string; at: string }>;
  },
): PlannedEvent[] {
  const day = 86_400_000;
  const out: PlannedEvent[] = [];
  out.push({
    dedupeKey: `retrain:after:${o.lastModelAt ?? 0}`,
    kind: "retrain_reminder",
    title: o.lastModelAt ? `Review/retrain learner (last model ${new Date(o.lastModelAt).toISOString().slice(0, 10)})` : "Learner has no model yet: check data collection",
    dueAt: (o.lastModelAt ?? now) + o.retrainDays * day,
  });
  const ws = isoWeekStart(now);
  out.push({
    dedupeKey: `backup:${new Date(ws).toISOString().slice(0, 10)}`,
    kind: "backup_reminder",
    title: "Back up the database and settings",
    dueAt: ws + o.backupDays * day,
  });
  for (const c of o.calendar) {
    const at = Date.parse(c.at);
    if (Number.isFinite(at)) out.push({ dedupeKey: `cal:${at}:${normalizeTitle(c.title)}`, kind: "calendar", title: c.title, dueAt: at });
  }
  return out;
}

/* ───────── predictability ───────── */

export const SIGNAL_STALE_S = 15 * 60;

export function predictabilityFrom(l: LearnerSnapshot | undefined, now: number): Predictability {
  const empty = { probability: null, rawProbability: null, n: null, wfHitRate: null, wilsonLow: null, baseline: null, modelVersion: null, signalAgeS: null };
  if (!l) return { ...empty, state: "no_model", note: "learner not running" };
  const a = l.active;
  if (!a) return { ...empty, state: "no_model", note: l.data.lastTrainNote };
  const base = {
    n: a.selectedN,
    wfHitRate: a.hitRate,
    wilsonLow: a.wilsonLow,
    baseline: a.baseline,
    modelVersion: a.version,
  };
  const latest = l.latest;
  const ageS = latest ? (now - latest.ts) / 1000 : null;
  const raw = latest?.probability ?? null;
  if (!l.gateOpen) {
    return { ...base, state: "quiet", probability: null, rawProbability: raw, signalAgeS: ageS, note: "Latest walk-forward did not clear the edge gate; no probability is surfaced as a signal." };
  }
  if (!latest || ageS === null || ageS > SIGNAL_STALE_S) {
    return { ...base, state: "stale", probability: null, rawProbability: raw, signalAgeS: ageS, note: "No recent radar call to score." };
  }
  if (latest.decision === "passed") {
    return { ...base, state: "ready", probability: raw, rawProbability: raw, signalAgeS: ageS, note: "Latest call cleared model threshold." };
  }
  return { ...base, state: "quiet", probability: null, rawProbability: raw, signalAgeS: ageS, note: `Latest call held back (${latest.reason}).` };
}
