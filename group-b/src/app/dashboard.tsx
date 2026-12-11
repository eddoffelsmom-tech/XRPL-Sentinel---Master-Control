"use client";

import { useCallback, useEffect, useState } from "react";
import type { OrganStatus } from "@/lib/sentinel/organ";
import type { MakerSnapshot, PortfolioSnapshot, RadarSnapshot, WatchdogSnapshot } from "@/lib/sentinel/types";

interface State {
  ts: number;
  kill: { engaged: boolean; reason: string | null };
  organs: OrganStatus[];
  states: { radar?: RadarSnapshot; watchdog?: WatchdogSnapshot; portfolio?: PortfolioSnapshot; maker?: MakerSnapshot };
}

const f = (n: number | null | undefined, d = 2) => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }));
const pct = (n: number, d = 1) => `${(n * 100).toFixed(d)}%`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const ago = (ts: number | null | undefined, now: number) => (ts ? `${Math.max(0, Math.round((now - ts) / 1000))}s ago` : "never");

function Card({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

function Pill({ tone, children }: { tone: "ok" | "warn" | "bad" | "mute"; children: React.ReactNode }) {
  const c = { ok: "bg-emerald-500/15 text-emerald-300", warn: "bg-amber-500/15 text-amber-300", bad: "bg-rose-500/15 text-rose-300", mute: "bg-slate-700/50 text-slate-300" }[tone];
  return <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${c}`}>{children}</span>;
}

function Stat({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "pos" | "neg" }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`truncate text-lg font-semibold ${tone === "pos" ? "text-emerald-400" : tone === "neg" ? "text-rose-400" : "text-slate-100"}`}>{value}</div>
      {sub && <div className="truncate text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

export default function Dashboard() {
  const [s, setS] = useState<State | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/state", { cache: "no-store" });
      if (r.status === 401) return window.location.reload();
      setS((await r.json()) as State);
      setErr(null);
    } catch {
      setErr("connection lost");
    }
    setNow(Date.now());
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 4000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  async function kill() {
    if (!confirm("Engage the kill switch? Execution stops until an operator releases it outside the web view.")) return;
    await fetch("/api/kill", { method: "POST" });
    load();
  }

  const radar = s?.states.radar;
  const wd = s?.states.watchdog;
  const pf = s?.states.portfolio;
  const mk = s?.states.maker;
  const feed = wd?.feed.status;

  return (
    <main className="mx-auto max-w-3xl space-y-4 bg-slate-950 px-4 py-5 text-slate-200">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-widest text-emerald-400">XRPL Sentinel</p>
          <h1 className="text-xl font-semibold text-slate-100">Read-only console</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {err && <Pill tone="bad">{err}</Pill>}
          <Pill tone={feed === "ok" ? "ok" : feed ? "bad" : "mute"}>feed: {feed ?? "…"}</Pill>
          <Pill tone={wd?.db.ok === false ? "bad" : "ok"}>db {wd?.db.ok === false ? "down" : "ok"}</Pill>
          {s?.kill.engaged ? (
            <Pill tone="bad">KILL ENGAGED</Pill>
          ) : (
            <button onClick={kill} className="rounded-full bg-rose-600 px-3 py-1 text-xs font-semibold text-white active:bg-rose-700">
              Kill
            </button>
          )}
        </div>
      </header>

      {!s ? (
        <p className="py-10 text-center text-slate-500">Loading snapshot…</p>
      ) : (
        <>
          <Card title="Market" right={<Pill tone="mute">{radar?.network ?? "—"}</Pill>}>
            <div className="grid grid-cols-3 gap-3">
              <Stat label="XRP/USD (CEX)" value={radar?.cex ? `$${f(radar.cex.price, 4)}` : "—"} sub={radar?.cex?.source} />
              <Stat label={`DEX mid ${radar?.pair ?? ""}`} value={f(radar?.dex?.mid, 4)} sub={`spread ${f(radar?.dex?.spreadBps, 1)} bps`} />
              <Stat label="Book" value={`${f(radar?.dex?.bid, 4)} / ${f(radar?.dex?.ask, 4)}`} sub={`ledger ${radar?.dex?.ledgerIndex ?? "—"}`} />
            </div>
            {wd && wd.feed.status !== "ok" && <p className="mt-3 text-xs text-amber-300">{wd.feed.detail}</p>}
            {radar?.errors.length ? <p className="mt-2 break-words text-xs text-slate-500">{radar.errors.join(" • ")}</p> : null}
          </Card>

          <PortfolioCard pf={pf} now={now} />
          <MakerCard mk={mk} />

          <Card title="Organs">
            <ul className="space-y-1 text-sm">
              {s.organs.map((o) => (
                <li key={o.id} className="flex items-center justify-between gap-2">
                  <span>{o.name}</span>
                  <span className="flex items-center gap-2 text-xs text-slate-500">
                    {o.lastError && <span className="max-w-[12rem] truncate text-amber-400" title={o.lastError}>{o.lastError}</span>}
                    <Pill tone={!o.running ? "bad" : o.tasks.some((t) => t.failures > 0) ? "warn" : "ok"}>{o.running ? "running" : "stopped"}</Pill>
                    <span>{ago(o.lastBeat, now)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
      <footer className="pb-6 text-center text-xs text-slate-600">Read-only view · no signing endpoints · simulated data is labelled and never actionable</footer>
    </main>
  );
}

function PortfolioCard({ pf, now }: { pf?: PortfolioSnapshot; now: number }) {
  if (!pf) return <Card title="Portfolio"><p className="text-sm text-slate-500">Waiting for first poll…</p></Card>;
  const a = pf.aggregate;
  if (pf.accounts.length === 0) {
    return (
      <Card title="Portfolio">
        <p className="text-sm text-slate-400">
          No watch-only accounts configured. Add rows to <code className="text-slate-300">sentinel_accounts</code> (address, label, kind, target_ratio).
        </p>
      </Card>
    );
  }
  return (
    <Card title="Portfolio" right={<Pill tone={a.blended.complete ? "ok" : "warn"}>{a.blended.complete ? "complete" : "partial"}</Pill>}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Blended" value={`${f(a.blended.totalXrp, 1)} XRP`} sub={a.blended.totalUsd !== null ? `≈ $${f(a.blended.totalUsd, 0)}` : "no USD price"} />
        <Stat label="Slots" value={`${f(a.slots.totalXrp, 1)} XRP`} sub={`${a.slots.accounts} acct`} />
        <Stat label="Locked reserve" value={`${f(a.blended.lockedReserveXrp, 1)} XRP`} sub={`in offers ${f(a.blended.offerCommittedXrp, 1)}`} />
        <Stat label="Free XRP" value={f(a.blended.freeXrp, 1)} sub={a.blended.unpricedCount ? `${a.blended.unpricedCount} unpriced` : "all priced"} />
      </div>

      <div className="mt-4 grid grid-cols-3 gap-3 border-t border-slate-800 pt-3">
        <Stat label="Top asset" value={a.concentration.topAsset?.split(":")[0] ?? "—"} sub={pct(a.concentration.topAssetShare, 0)} tone={a.concentration.warn ? "neg" : undefined} />
        <Stat label="Effective assets" value={f(a.concentration.effectiveAssets, 1)} sub={`HHI ${f(a.concentration.hhi, 2)}`} />
        <Stat label="Top account" value={a.concentration.topAccount ?? "—"} sub={pct(a.concentration.topAccountShare, 0)} />
      </div>

      {a.drift.length > 0 && (
        <div className="mt-4 space-y-2 border-t border-slate-800 pt-3">
          <div className="text-xs uppercase tracking-wide text-slate-500">Drift vs target {a.driftWarn && <span className="text-amber-400">· rebalance suggested</span>}</div>
          {a.drift.map((d) => (
            <div key={d.address} className="text-sm">
              <div className="flex justify-between">
                <span>{d.label}</span>
                <span className={Math.abs(d.driftPct) >= 5 ? "text-amber-300" : "text-slate-400"}>
                  {pct(d.actualShare, 1)} / {pct(d.targetShare, 1)} ({d.driftPct >= 0 ? "+" : ""}
                  {d.driftPct.toFixed(1)}pp{d.reliable ? "" : " ?"})
                </span>
              </div>
              <div className="relative mt-1 h-1.5 rounded bg-slate-800">
                <div className="absolute h-1.5 rounded bg-emerald-500/70" style={{ width: `${Math.min(100, d.actualShare * 100)}%` }} />
                <div className="absolute -top-0.5 h-2.5 w-0.5 bg-slate-200" style={{ left: `${Math.min(100, d.targetShare * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 space-y-3 border-t border-slate-800 pt-3">
        {pf.accounts.map((acc) => (
          <details key={acc.address} className="rounded-lg bg-slate-950/60 p-3">
            <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm">
              <span className="truncate">
                {acc.label} <span className="text-xs text-slate-500">{short(acc.address)} · {acc.kind}</span>
              </span>
              <span className="flex items-center gap-2">
                {acc.status !== "ok" && <Pill tone={acc.status === "unfunded" ? "mute" : acc.status === "stale" ? "warn" : "bad"}>{acc.status}</Pill>}
                <span className="font-medium">{f(acc.totalXrp, 1)} XRP</span>
              </span>
            </summary>
            <div className="mt-2 space-y-1 text-xs text-slate-400">
              {acc.error && <p className="break-words text-amber-300">{acc.error}</p>}
              <p>
                balance {f(acc.balanceXrp, 2)} · locked {f(acc.reserve.lockedXrp, 2)} ({acc.ownerCount} objects) · in offers {f(acc.offerCommittedXrp, 2)} · free {f(acc.freeXrp, 2)} · {acc.openOffers} offers · {acc.ammPositions} AMM
              </p>
              {acc.holdings.map((h, i) => (
                <div key={i} className="flex justify-between">
                  <span>
                    {h.symbol} <span className="text-slate-600">{h.location}</span>
                  </span>
                  <span>
                    {f(h.amount, 2)} {h.valueXrp === null ? <span className="text-amber-400">(unpriced)</span> : `≈ ${f(h.valueXrp, 1)} XRP`}
                  </span>
                </div>
              ))}
              <p className="text-slate-600">fetched {ago(acc.fetchedAt, now)}</p>
            </div>
          </details>
        ))}
      </div>
    </Card>
  );
}

function MakerCard({ mk }: { mk?: MakerSnapshot }) {
  if (!mk) return <Card title="Maker"><p className="text-sm text-slate-500">Waiting for first tick…</p></Card>;
  const wf = mk.walkForward;
  const tone = mk.state === "quoting" ? "ok" : mk.state === "paused" ? "warn" : "mute";
  const dPos = mk.stats.deltaVsHoldQuote;
  return (
    <Card
      title="Maker"
      right={
        <span className="flex gap-2">
          <Pill tone="mute">PAPER</Pill>
          <Pill tone={tone}>
            {mk.state}
            {mk.mode !== "none" ? ` · ${mk.mode}` : ""}
          </Pill>
        </span>
      }
    >
      {mk.reasons.length > 0 && (
        <ul className="mb-3 space-y-1 rounded-lg bg-amber-950/40 p-2 text-xs text-amber-200">
          {mk.reasons.map((r, i) => (
            <li key={i}>• {r}</li>
          ))}
        </ul>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Bid quote" value={mk.quotes.bid ? f(mk.quotes.bid.price, 4) : "—"} sub={mk.quotes.bid ? `${f(mk.quotes.bid.xrp, 1)} XRP` : undefined} />
        <Stat label="Ask quote" value={mk.quotes.ask ? f(mk.quotes.ask.price, 4) : "—"} sub={mk.quotes.ask ? `${f(mk.quotes.ask.xrp, 1)} XRP` : undefined} />
        <Stat label="Half-spread" value={mk.params.halfSpreadBps === null ? "—" : `${f(mk.params.halfSpreadBps, 1)} bps`} sub={`vol ${f(mk.params.volBps, 1)} · skew ${f(mk.params.skewBps, 1)}`} />
        <Stat label="Quotes / hr" value={`${mk.quoteBudget.lastHour}/${mk.quoteBudget.max}`} />
      </div>

      {mk.inventory && (
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800 pt-3 sm:grid-cols-4">
          <Stat label="Paper XRP" value={f(mk.inventory.xrp, 1)} sub={`net ${mk.inventory.netXrp >= 0 ? "+" : ""}${f(mk.inventory.netXrp, 1)}`} />
          <Stat label={`Paper ${mk.pair.split("/")[1]}`} value={f(mk.inventory.quote, 2)} />
          <Stat label="Realized (round trips)" value={f(mk.stats.realizedPnlQuote, 3)} sub={`${mk.stats.winningTrips}/${mk.stats.roundTrips} winning`} tone={mk.stats.realizedPnlQuote > 0 ? "pos" : mk.stats.realizedPnlQuote < 0 ? "neg" : undefined} />
          <Stat label="vs not quoting" value={`${dPos >= 0 ? "+" : ""}${f(dPos, 3)}`} sub={`${mk.stats.fills} fills`} tone={dPos > 0 ? "pos" : dPos < 0 ? "neg" : undefined} />
        </div>
      )}

      <div className="mt-4 border-t border-slate-800 pt-3 text-sm">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs uppercase tracking-wide text-slate-500">Walk-forward vs not quoting</span>
          {wf && <Pill tone={wf.beatsHold ? "ok" : wf.worseThanHold ? "bad" : "mute"}>{wf.beatsHold ? "beats hold" : wf.worseThanHold ? "worse than hold" : wf.enoughData ? "inconclusive" : "collecting"}</Pill>}
        </div>
        {wf ? (
          <p className="text-xs text-slate-400">
            {wf.n} windows (need {wf.enoughData ? "✓" : "more"}) · mean {f(wf.meanDelta, 3)} · 95% one-sided bound [{f(wf.lowerBound, 3)}, {f(wf.upperBound, 3)}] · {wf.positiveWindows}/{wf.n} positive · always-quote {f(wf.alwaysQuote, 3)} · gated OOS {f(wf.gatedQuote, 3)}
          </p>
        ) : (
          <p className="text-xs text-slate-500">Not enough marks yet.</p>
        )}
        <p className="mt-2 text-[11px] text-slate-600">Paper fills use a conservative cross-through model; direction/edge is simulated and not actionable.</p>
        {mk.lastBlock && <p className="mt-1 break-words text-[11px] text-slate-500">last gateway block: {mk.lastBlock.reasons.join("; ")}</p>}
      </div>
    </Card>
  );
}
