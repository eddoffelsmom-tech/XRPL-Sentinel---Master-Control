"use client";

import { useCallback, useEffect, useState } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any */
type S = any;

const fmt = (v: number | null | undefined, d = 2) => (v === null || v === undefined ? "—" : v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }));
const sgn = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}`);
const ago = (ts: string | number, now: number) => {
  const s = Math.max(0, Math.round((now - new Date(ts).getTime()) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
};
const tone = { ok: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30", warn: "bg-amber-500/15 text-amber-300 border-amber-500/30", down: "bg-rose-500/15 text-rose-300 border-rose-500/30", info: "bg-sky-500/15 text-sky-300 border-sky-500/30", mute: "bg-white/5 text-slate-400 border-white/10" } as const;

function Badge({ t, children }: { t: keyof typeof tone; children: React.ReactNode }) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${tone[t]}`}>{children}</span>;
}
function Card({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}
function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-lg font-semibold tabular-nums text-white">{value}</div>
      {sub && <div className="text-xs text-slate-500">{sub}</div>}
    </div>
  );
}
function Spark({ a, b }: { a: number[]; b: number[] }) {
  if (a.length < 2) return <div className="h-20 grid place-items-center text-xs text-slate-600">collecting samples…</div>;
  const all = [...a, ...b];
  const lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || 1;
  const pts = (v: number[]) => v.map((y, i) => `${(i / (v.length - 1)) * 300},${58 - ((y - lo) / span) * 54}`).join(" ");
  return (
    <svg viewBox="0 0 300 60" className="h-20 w-full">
      <polyline points={pts(a)} fill="none" stroke="#38bdf8" strokeWidth="1.5" />
      <polyline points={pts(b)} fill="none" stroke="#f472b6" strokeWidth="1.5" />
    </svg>
  );
}
function Bar({ label, used, max, unit }: { label: string; used: number; max: number; unit: string }) {
  const p = max > 0 ? Math.min(100, (used / max) * 100) : 0;
  return (
    <div>
      <div className="flex justify-between text-xs text-slate-400"><span>{label}</span><span className="tabular-nums">{fmt(used, 0)} / {fmt(max, 0)} {unit}</span></div>
      <div className="mt-1 h-1.5 rounded bg-white/10"><div className={`h-1.5 rounded ${p > 80 ? "bg-amber-400" : "bg-sky-400"}`} style={{ width: `${p}%` }} /></div>
    </div>
  );
}

export default function Dashboard({ authMode }: { authMode: "token" | "open" }) {
  const [s, setS] = useState<S>(null);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/state", { cache: "no-store" });
      if (r.status === 401) { window.location.href = "/login"; return; }
      if (!r.ok) throw new Error(String(r.status));
      setS(await r.json());
      setErr("");
    } catch { setErr("Connection lost — retrying…"); }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 3000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [load]);

  async function kill() {
    if (!confirm("Engage the KILL SWITCH? All execution will be blocked until released on the host.")) return;
    await fetch("/api/kill", { method: "POST" });
    load();
  }
  async function logout() { await fetch("/api/logout", { method: "POST" }); window.location.href = "/login"; }

  if (!s) return <main className="grid min-h-screen place-items-center text-slate-500">{err || "Loading Sentinel…"}</main>;

  const r = s.radar, w = s.watchdog, risk = s.risk, modules = s.modules ?? {};
  const now = s.now as number;
  const edge = r?.edge;
  const verdictTone = edge?.verdict === "edge" ? "ok" : edge?.verdict === "no_edge" ? "warn" : "mute";

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 pb-16 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-5">
        <div>
          <h1 className="text-xl font-semibold text-white">XRPL Sentinel</h1>
          <p className="mt-1 text-sm text-slate-400">Read-only operator desk · dry-run only · no live execution</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge t="mute">DRY-RUN ONLY</Badge>
          <Badge t={r?.simulated ? "warn" : "info"}>{r?.simulated ? "SIMULATED FEED" : "PUBLIC XRPL FEED"}</Badge>
          <Badge t="mute">{risk.network}</Badge>
          <Badge t="mute">{risk.executionMode.replace("_", " ")}</Badge>
          <Badge t={w?.overall ?? "warn"}>health: {w?.overall ?? "…"}</Badge>
          <Badge t={risk.kill.engaged ? "down" : "ok"}>{risk.kill.engaged ? "KILL ENGAGED" : "kill: off"}</Badge>
        </div>
      </header>

      {err && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-sm text-amber-200">{err}</p>}
      {r?.simulated && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-sm text-amber-200">Simulator is driving the feeds (SENTINEL_FEED_MODE=sim). Results are demo-only, never trade-eligible, and never mixed into live statistics.</p>}
      {authMode === "open" && <p className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-2 text-sm text-sky-200">Open local mode — set SENTINEL_WEB_TOKEN before exposing this through a tunnel. Remote kill is disabled.</p>}
      {risk.kill.engaged && <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2 text-sm text-rose-200">Kill switch engaged{risk.kill.reason ? `: ${risk.kill.reason}` : ""}. Release on the host: <code>node scripts/sentinel-release-kill.mjs</code></p>}

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Operations overview</h2>
          <p className="text-sm text-slate-500">Feed health, market context, and system guardrails.</p>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Radar" right={<Badge t={r?.status === "live" ? "ok" : "warn"}>{r?.status ?? "starting"}</Badge>}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="BTC (CEX)" value={fmt(r?.prices.btc, 0)} sub={r?.moves ? `${sgn(r.moves.btcBps)} bps / ${r.moves.windowS}s` : undefined} />
            <Stat label="XRP (CEX)" value={fmt(r?.prices.xrp, 4)} sub={r?.moves ? `${sgn(r.moves.xrpBps)} bps` : undefined} />
            <Stat label="XRP (XRPL DEX)" value={fmt(r?.prices.dex, 4)} sub={r?.moves ? `${sgn(r.moves.dexBps)} bps` : undefined} />
            <Stat label="DEX spread" value={r?.prices.dexSpreadBps != null ? `${r.prices.dexSpreadBps.toFixed(1)} bps` : "—"} />
          </div>
          <div className="mt-3"><Spark a={r?.spark.xrp ?? []} b={r?.spark.dex ?? []} /></div>
          <div className="flex gap-3 text-xs text-slate-500"><span className="text-sky-400">● CEX XRP</span><span className="text-pink-400">● DEX mid</span></div>
          <dl className="mt-3 space-y-1 text-sm">
            {(["xrp", "btc"] as const).map((k) => {
              const l = r?.leadLag[k];
              return (
                <div key={k} className="flex justify-between">
                  <dt className="text-slate-400">{k === "xrp" ? "CEX XRP → DEX" : "BTC → DEX"} lag</dt>
                  <dd className="tabular-nums text-white">{l ? `${l.lagS > 0 ? "DEX trails " + l.lagS + "s" : l.lagS < 0 ? "DEX leads " + -l.lagS + "s" : "in sync"} (ρ=${l.corr.toFixed(2)})` : "measuring…"}</dd>
                </div>
              );
            })}
          </dl>
        </Card>

        <Card title="Radar validation" right={<Badge t={verdictTone}>{edge?.verdict?.replace("_", " ") ?? "—"}</Badge>}>
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Resolved (OOS)" value={edge?.n ?? 0} sub={`${r?.pending ?? 0} pending`} />
            <Stat label="Hit rate" value={edge?.n ? `${(edge.hitRate * 100).toFixed(0)}%` : "—"} sub={edge?.n ? `${edge.hits}/${edge.n}` : undefined} />
            <Stat label="Baseline" value={edge?.n ? `${(edge.baseline * 100).toFixed(0)}%` : "—"} sub={edge?.n ? `95% LB ${(edge.wilsonLower * 100).toFixed(0)}%` : undefined} />
          </div>
          <p className="mt-3 text-sm text-slate-400">{edge?.reason}</p>
          <p className="mt-2 text-xs text-slate-500">Signals are logged as <b>shadow</b> (silent, never pushed, never trade-eligible) until the lower confidence bound of the out-of-sample hit rate beats both 50% and the unconditional baseline.</p>
          {r?.lastSignal && <p className="mt-2 text-xs text-slate-500">Last signal: {r.lastSignal.source} {r.lastSignal.direction > 0 ? "▲" : "▼"} {Math.abs(r.lastSignal.gapBps).toFixed(0)} bps gap · {r.lastSignal.actionable ? "actionable" : "shadow"}</p>}
        </Card>

        <Card title="Watchdog" right={<Badge t={w?.overall ?? "warn"}>{w?.overall ?? "…"}</Badge>}>
          <ul className="space-y-2 text-sm">
            {w && ([["CEX feed", w.feeds.cex], ["XRPL feed", w.feeds.dex]] as const).map(([n, f]) => (
              <li key={n} className="flex items-start justify-between gap-2">
                <span className="text-slate-300">{n}</span>
                <span className="text-right"><Badge t={f.level}>{f.code}</Badge><div className="mt-0.5 max-w-[16rem] text-xs text-slate-500">{f.detail}</div></span>
              </li>
            ))}
            {w?.organs.map((o: S) => (
              <li key={o.id} className="flex items-start justify-between gap-2">
                <span className="text-slate-300">{o.name}</span>
                <span className="text-right"><Badge t={o.level}>{o.level}</Badge><div className="mt-0.5 max-w-[16rem] text-xs text-slate-500">{o.detail}</div></span>
              </li>
            ))}
            <li className="flex justify-between"><span className="text-slate-300">Database</span><Badge t={w?.db ?? "warn"}>{w?.db ?? "…"}</Badge></li>
            <li className="flex justify-between"><span className="text-slate-300">Phone push (ntfy)</span><Badge t={s.push.ntfy ? "ok" : "mute"}>{s.push.ntfy ? "on" : "off"}</Badge></li>
          </ul>
        </Card>

        <Card title="Risk guardrails" right={<Badge t="mute">read-only</Badge>}>
          <div className="space-y-3">
            <Bar label="Trades this hour" used={risk.usage.tradesLastHour} max={risk.limits.maxTradesPerHour} unit="" />
            <Bar label="XRP last 24h" used={risk.usage.xrpLast24h} max={risk.limits.maxDailyXrp} unit="XRP" />
            <dl className="grid grid-cols-2 gap-2 pt-1 text-xs text-slate-400">
              <div>Max / trade: <b className="text-slate-200">{risk.limits.maxTradeXrp} XRP</b></div>
              <div>Min free reserve: <b className="text-slate-200">{risk.limits.minFreeReserveXrp} XRP</b></div>
              <div>Max slippage: <b className="text-slate-200">{risk.limits.maxSlippageBps} bps</b></div>
              <div>Max quote age: <b className="text-slate-200">{risk.limits.maxQuoteAgeS}s</b></div>
              <div className="col-span-2">Mainnet: <b className="text-slate-200">{risk.mainnetAllowedByHost ? "enabled by host (still needs per-trade confirm)" : "locked"}</b></div>
            </dl>
          </div>
        </Card>
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Read-only organs</h2>
          <p className="text-sm text-slate-500">Current snapshots from the existing state API.</p>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Portfolio" right={<Badge t={modules.portfolio ? "ok" : "mute"}>{modules.portfolio ? "snapshot" : "no snapshot"}</Badge>}>
            {modules.portfolio ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Stat label="Watched accounts" value={modules.portfolio.aggregate?.blended?.accounts ?? modules.portfolio.accounts?.length ?? 0} />
                  <Stat label="Total XRP" value={fmt(modules.portfolio.aggregate?.blended?.totalXrp, 4)} />
                  <Stat label="Watch XRP" value={fmt(modules.portfolio.aggregate?.watch?.totalXrp, 4)} />
                  <Stat label="Slot XRP" value={fmt(modules.portfolio.aggregate?.slots?.totalXrp, 4)} />
                  <Stat label="Free XRP" value={fmt(modules.portfolio.aggregate?.blended?.freeXrp, 4)} />
                  <Stat label="Locked reserve" value={fmt(modules.portfolio.aggregate?.blended?.lockedReserveXrp, 4)} />
                </div>
                {modules.portfolio.accounts?.length > 0 && (
                  <ul className="mt-4 divide-y divide-white/5 rounded-xl border border-white/5 px-3">
                    {modules.portfolio.accounts.map((account: S) => (
                      <li key={`${account.network}:${account.address}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-200">{account.label || "Unlabeled account"} <span className="font-normal text-slate-500">· {account.network}</span></div>
                          <div className="truncate text-xs text-slate-600">{account.address}</div>
                        </div>
                        <div className="text-right">
                          <Badge t={account.status === "ok" ? "ok" : account.status === "error" || account.status === "stale" ? "warn" : "mute"}>{account.status}</Badge>
                          <div className="mt-1 text-xs tabular-nums text-slate-400">{fmt(account.totalXrp, 4)} XRP</div>
                        </div>
                        {account.error && <p className="w-full text-xs text-amber-300">{account.error}</p>}
                      </li>
                    ))}
                  </ul>
                )}
                {modules.portfolio.note && <p className="mt-3 text-xs text-slate-500">{modules.portfolio.note}</p>}
                {modules.portfolio.aggregate?.missingAccounts?.length > 0 && <p className="mt-2 text-xs text-amber-300">Unavailable accounts: {modules.portfolio.aggregate.missingAccounts.join(", ")}</p>}
                <p className="mt-2 text-xs text-slate-500">{modules.portfolio.aggregate?.byAsset?.length ?? 0} asset groups · as of {ago(modules.portfolio.ts, now)} ago</p>
              </>
            ) : <p className="text-sm text-slate-500">No portfolio snapshot is available.</p>}
          </Card>

          <Card title="Scanner" right={<Badge t={modules.scanner ? "info" : "mute"}>{modules.scanner?.ranked?.length ?? 0} ranked</Badge>}>
            {modules.scanner?.ranked?.length ? (
              <ul className="space-y-2 text-sm">
                {modules.scanner.ranked.slice(0, 5).map((row: S) => (
                  <li key={row.key} className="flex items-start justify-between gap-3">
                    <span className="text-slate-200">{row.rank}. {row.label}</span>
                    <span className="text-right text-xs text-slate-400">score {fmt(row.score, 4)} · spread {row.spreadBps == null ? "—" : `${fmt(row.spreadBps, 1)} bps`}{row.flag ? ` · ${row.flag}` : ""}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-500">{modules.scanner?.note ?? "No scanner snapshot is available."}</p>}
            {modules.scanner?.asOf && <p className="mt-2 text-xs text-slate-600">As of {ago(modules.scanner.asOf, now)} ago</p>}
          </Card>

          <Card title="Learner" right={<Badge t={modules.learner?.gateOpen ? "ok" : "mute"}>{modules.learner?.gateOpen ? "gate open" : "gate closed"}</Badge>}>
            {modules.learner ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Stat label="Active model" value={modules.learner.active ? `v${modules.learner.active.version}` : "none"} />
                  <Stat label="Status" value={modules.learner.status ?? "—"} />
                  <Stat label="Labelled" value={modules.learner.data?.labelled ?? 0} />
                  <Stat label="Unresolved" value={modules.learner.data?.unresolved ?? 0} />
                </div>
                <p className="mt-3 text-xs text-slate-500">{modules.learner.data?.lastTrainNote ?? "No learner status available."}</p>
              </>
            ) : <p className="text-sm text-slate-500">No learner snapshot is available.</p>}
          </Card>

          <Card title="Briefing" right={<Badge t={modules.briefing ? "info" : "mute"}>{modules.briefing?.sources?.length ?? 0} sources</Badge>}>
            {modules.briefing?.highlights?.length ? (
              <ul className="space-y-2 text-sm">
                {modules.briefing.highlights.map((item: S) => (
                  <li key={`${item.source}:${item.title}`}>
                    <div className="text-slate-200">{item.title}</div>
                    <div className="text-xs text-slate-500">{item.detail}</div>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-500">{modules.briefing?.note ?? "No briefing snapshot is available."}</p>}
            {modules.briefing && <p className="mt-2 text-xs text-slate-600">Predictability: {modules.briefing.predictability?.state ?? "unavailable"}</p>}
          </Card>

          <Card title="Recipes catalog" right={<Badge t="mute">read-only</Badge>}>
            {modules.recipes?.entries?.length ? (
              <ul className="space-y-2 text-sm">
                {modules.recipes.entries.map((entry: S) => (
                  <li key={entry.id}>
                    <div className="text-slate-200">{entry.title}</div>
                    <div className="text-xs text-slate-500">{entry.description}</div>
                    <div className="text-xs text-slate-600">Snapshot: {entry.source}</div>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-500">No catalog entries are available.</p>}
            <p className="mt-2 text-xs text-slate-600">Display only; entries cannot be armed or run.</p>
          </Card>

          <Card title="Autotrade status" right={<Badge t="mute">dry-run only</Badge>}>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dd className="text-slate-300">{modules.autotrade?.status ?? "deferred"} · {modules.autotrade?.mode ?? "dry-run"}</dd>
                {modules.autotrade?.note && <dd className="mt-1 text-xs text-slate-500">{modules.autotrade.note}</dd>}
                <dd className="mt-2 text-xs text-slate-400">
                  Market: {modules.autotrade?.plan?.market ?? "—"} · Score: {fmt(modules.autotrade?.plan?.score, 4)} · Spread: {modules.autotrade?.plan?.spreadBps == null ? "—" : `${fmt(modules.autotrade.plan.spreadBps, 1)} bps`}
                </dd>
                <dd className="mt-1 text-xs text-slate-500">{modules.autotrade?.plan?.reason ?? "No scanner row."}</dd>
                <dd className="mt-1 text-xs font-medium text-slate-400">Action: {modules.autotrade?.plan?.action ?? "none"} · cannot send</dd>
              </div>
            </dl>
          </Card>
          <Card title="Maker status" right={<Badge t="mute">disabled</Badge>}>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dd className="text-slate-300">{modules.maker?.status ?? "disabled"} · {modules.maker?.mode ?? "paper-read-only"}</dd>
                {modules.maker && (
                  <dd className="mt-1 text-xs text-slate-500">
                    Paper fills: {modules.maker.fills ?? 0} · marks: {modules.maker.marks ?? 0}
                  </dd>
                )}
                <dd className="mt-1 text-xs text-slate-500">{modules.maker?.note ?? "Placement is disabled; only existing paper data is read."}</dd>
              </div>
            </dl>
          </Card>
        </div>
      </section>

      <section className="space-y-3">
      <h2 className="text-lg font-semibold text-white">Activity and audit</h2>
      <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Alerts" right={<span className="text-xs text-slate-500">{s.alerts.length} recent</span>}>
        {s.alerts.length === 0 ? <p className="text-sm text-slate-500">No alerts yet. The radar stays quiet unless a CEX move leaves the DEX behind.</p> : (
          <ul className="divide-y divide-white/5">
            {s.alerts.map((a: S) => (
              <li key={a.id} className="flex items-start gap-2 py-2">
                <Badge t={a.severity === "critical" ? "down" : a.severity === "warn" ? "warn" : a.actionable ? "ok" : "mute"}>{a.kind === "lead_gap" ? (a.actionable ? "signal" : "shadow") : a.severity}</Badge>
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-slate-200">{a.title}</div>
                  <div className="text-xs text-slate-500">{a.body}</div>
                </div>
                <span className="shrink-0 text-xs text-slate-600">{ago(a.ts, now)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Gateway audit log (append-only)">
        {s.audit.length === 0 ? <p className="text-sm text-slate-500">No gateway decisions yet.</p> : (
          <ul className="divide-y divide-white/5 text-sm">
            {s.audit.map((a: S) => (
              <li key={a.id} className="flex items-center justify-between gap-2 py-1.5">
                <span className="flex items-center gap-2"><Badge t={a.event === "blocked" || a.event === "kill_engaged" ? "warn" : a.event === "failed" ? "down" : "info"}>{a.event}</Badge><span className="text-slate-400">{a.network} · {fmt(a.xrp, 2)} XRP</span></span>
                <span className="text-xs text-slate-600">{ago(a.ts, now)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      </div>
      </section>

      <footer className="flex flex-wrap items-center justify-between gap-2 pt-2">
        <span className="text-xs text-slate-600">Hub up {ago(s.hub.startedAt, now)} · organs: {s.hub.organs.map((o: S) => o.id).join(", ")}</span>
        <div className="flex gap-2">
          {authMode === "token" && !risk.kill.engaged && <button onClick={kill} className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-sm text-rose-300">Engage kill switch</button>}
          {authMode === "token" && <button onClick={logout} className="rounded-lg border border-white/10 px-3 py-1.5 text-sm text-slate-400">Log out</button>}
        </div>
      </footer>
    </main>
  );
}
