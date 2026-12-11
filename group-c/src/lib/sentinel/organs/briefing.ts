import { and, desc, eq, gte, max, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { events, modelVersions, newsItems, sentinelAlerts, sentinelHoldings, sentinelTradeLog } from "@/db/schema";
import {
  deriveContext,
  parseFeed,
  planEvents,
  predictabilityFrom,
  scoreRelevance,
  titleHash,
  urlHash,
  type Context,
} from "../briefing-math";
import { Organ } from "../organ";
import { getSettings } from "../settings";
import type { BriefingSnapshot, LearnerSnapshot } from "../types";

type FeedHealth = BriefingSnapshot["feeds"][number];

export class BriefingOrgan extends Organ {
  readonly id = "briefing";
  readonly name = "Briefing";
  readonly description =
    "Deduped news + calendar/reminders, ranked by what you hold and what the system has recently alerted or audited. Attaches learner predictability (probability, n, walk-forward hit rate).";
  readonly requires = ["db", "learner"];
  readonly configSchema = [{ key: "briefing.refreshS", label: "Refresh (s)", type: "number" as const }];

  private feedHealth = new Map<string, FeedHealth>();
  private ctx: Context | null = null;

  protected onStart() {
    this.every("news", () => getSettings().briefing.refreshS * 1000, () => this.refreshNews(), 3_000);
    this.every("compose", 20_000, () => this.compose(), 1_000);
  }

  private async loadContext(): Promise<Context> {
    const cfg = getSettings().briefing;
    const since = new Date(Date.now() - 3 * 86_400_000);
    const [held, alerts, audit] = await Promise.all([
      db.select({ currency: sentinelHoldings.currency, amount: sentinelHoldings.amount }).from(sentinelHoldings),
      db
        .select({ source: sentinelAlerts.source, kind: sentinelAlerts.kind, title: sentinelAlerts.title, meta: sentinelAlerts.meta })
        .from(sentinelAlerts)
        .where(gte(sentinelAlerts.ts, since))
        .orderBy(desc(sentinelAlerts.ts))
        .limit(30),
      db
        .select({ network: sentinelTradeLog.network, side: sentinelTradeLog.side })
        .from(sentinelTradeLog)
        .where(gte(sentinelTradeLog.ts, new Date(Date.now() - 30 * 86_400_000)))
        .orderBy(desc(sentinelTradeLog.ts))
        .limit(20),
    ]);
    this.ctx = deriveContext({ held, watch: cfg.watch, alerts, audit });
    return this.ctx;
  }

  private async refreshNews() {
    const cfg = getSettings().briefing;
    const ctx = await this.loadContext();
    const now = Date.now();
    const maxAge = cfg.maxItemAgeDays * 86_400_000;
    for (const feed of cfg.feeds) {
      const h: FeedHealth = this.feedHealth.get(feed.name) ?? { name: feed.name, ok: false, lastFetch: null, items: 0, error: null };
      try {
        const res = await fetch(feed.url, {
          headers: { "user-agent": "xrpl-sentinel/1.0 (+read-only news briefing)", accept: "application/rss+xml, application/atom+xml, text/xml, */*" },
          signal: AbortSignal.timeout(8000),
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const xml = (await res.text()).slice(0, 2_000_000);
        const items = parseFeed(xml).filter((i) => i.publishedAt === null || now - i.publishedAt <= maxAge);
        for (const it of items.slice(0, 60)) {
          const rel = scoreRelevance(it, ctx, now);
          await db
            .insert(newsItems)
            .values({
              urlHash: urlHash(it.url),
              titleHash: titleHash(it.title),
              title: it.title.slice(0, 400),
              url: it.url.slice(0, 1000),
              source: feed.name,
              summary: it.summary,
              publishedAt: it.publishedAt ? new Date(it.publishedAt) : null,
              relevance: rel.score,
              reasons: rel.reasons,
            })
            .onConflictDoNothing(); // dedupe by normalized URL hash OR normalized title hash
        }
        h.ok = true;
        h.items = items.length;
        h.error = null;
      } catch (e) {
        h.ok = false;
        h.error = e instanceof Error ? e.message : String(e);
        this.log.warn(`feed ${feed.name} failed`, e);
      }
      h.lastFetch = Date.now();
      this.feedHealth.set(feed.name, h);
    }
    await this.compose();
  }

  private async syncEvents(now: number) {
    const cfg = getSettings().briefing;
    const [{ last }] = await db.select({ last: max(modelVersions.createdAt) }).from(modelVersions);
    const planned = planEvents(now, {
      lastModelAt: last ? last.getTime() : null,
      retrainDays: cfg.retrainReminderDays,
      backupDays: cfg.backupReminderDays,
      calendar: cfg.calendar,
    });
    for (const p of planned) {
      await db
        .insert(events)
        .values({ dedupeKey: p.dedupeKey, kind: p.kind, title: p.title, dueAt: new Date(p.dueAt) })
        .onConflictDoNothing();
    }
    // Rolling reminders are superseded by the current one (a new model / a new week).
    for (const kind of ["retrain_reminder", "backup_reminder"] as const) {
      const cur = planned.find((p) => p.kind === kind)!.dedupeKey;
      await db.update(events).set({ done: true }).where(and(eq(events.kind, kind), ne(events.dedupeKey, cur), eq(events.done, false)));
    }
  }

  private async compose() {
    const now = Date.now();
    const ctx = this.ctx ?? (await this.loadContext());
    await this.syncEvents(now);

    // Re-rank stored items with the *current* context (holdings/alerts change after ingestion).
    const since = new Date(now - getSettings().briefing.maxItemAgeDays * 86_400_000);
    const rows = await db
      .select()
      .from(newsItems)
      .where(gte(sql`coalesce(${newsItems.publishedAt}, ${newsItems.fetchedAt})`, since))
      .orderBy(desc(sql`coalesce(${newsItems.publishedAt}, ${newsItems.fetchedAt})`))
      .limit(200);
    const ranked = rows
      .map((r) => {
        const rel = scoreRelevance({ title: r.title, summary: r.summary, publishedAt: r.publishedAt?.getTime() ?? null }, ctx, now);
        return { r, rel };
      })
      .filter((x) => x.rel.score > 0)
      .sort((a, b) => b.rel.score - a.rel.score)
      .slice(0, 8);

    const [{ total }] = await db.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(newsItems);
    const evs = await db.select().from(events).where(eq(events.done, false)).orderBy(events.dueAt).limit(6);

    const snap: BriefingSnapshot = {
      asOf: now,
      context: { assets: ctx.assets, held: ctx.held, fromAlerts: ctx.fromAlerts, fromAudit: ctx.fromAudit },
      headlines: ranked.map(({ r, rel }) => ({
        id: r.id,
        title: r.title,
        url: r.url,
        source: r.source,
        publishedAt: r.publishedAt?.getTime() ?? null,
        relevance: rel.score,
        reasons: rel.reasons,
      })),
      events: evs.map((e) => ({ id: e.id, kind: e.kind, title: e.title, dueAt: e.dueAt.getTime(), overdue: e.dueAt.getTime() < now })),
      predictability: predictabilityFrom(this.hub.getState<LearnerSnapshot>("learner"), now),
      feeds: [...this.feedHealth.values()],
      newsTotal: total,
    };
    this.hub.setState("briefing", snap);
  }
}
