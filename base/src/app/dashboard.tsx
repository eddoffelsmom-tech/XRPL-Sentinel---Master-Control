"use client";

import { useCallback, useEffect, useState } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any */
type S = any;
type SectionKey = "market" | "portfolio" | "scanner" | "learner" | "briefing" | "recipes" | "execution";
type DisplayPrefs = { compact: boolean; visible: Record<SectionKey, boolean> };

const STORAGE_KEY = "sentinel.operator-display.v1";
const SECTION_LABELS: Record<SectionKey, string> = {
  market: "Market",
  portfolio: "Portfolio",
  scanner: "Scanner",
  learner: "Learner",
  briefing: "Briefing",
  recipes: "Recipes",
  execution: "Execution status",
};
const DEFAULT_DISPLAY: DisplayPrefs = {
  compact: false,
  visible: { market: true, portfolio: true, scanner: true, learner: true, briefing: true, recipes: true, execution: true },
};
const badgeTone = {
  ok: "border-cyan-400/30 bg-cyan-400/10 text-cyan-200",
  warn: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  down: "border-rose-400/30 bg-rose-400/10 text-rose-200",
  info: "border-sky-400/30 bg-sky-400/10 text-sky-200",
  mute: "border-slate-700 bg-slate-900/80 text-slate-400",
} as const;

function Badge({ tone = "mute", children }: { tone?: keyof typeof badgeTone; children: React.ReactNode }) {
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] ${badgeTone[tone]}`}>{children}</span>;
}

function Panel({ title, description, status, children, compact }: {
  title: string;
  description?: string;
  status?: React.ReactNode;
  children: React.ReactNode;
  compact: boolean;
}) {
  return (
    <section className={`rounded-2xl border border-cyan-950 bg-[#080d14] shadow-[0_0_28px_rgba(8,145,178,0.06)] ${compact ? "p-3" : "p-5"}`}>
      <div className={`flex flex-wrap items-start justify-between gap-3 ${compact ? "mb-3" : "mb-5"}`}>
        <div>
          <h2 className="text-sm font-bold uppercase tracking-[0.16em] text-cyan-100">{title}</h2>
          {description && <p className="mt-1 text-xs text-slate-500">{description}</p>}
        </div>
        {status}
      </div>
      {children}
    </section>
  );
}

function Metric({ label, value, detail }: { label: string; value: React.ReactNode; detail?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-500">{label}</div>
      <div className="mt-1 break-words text-lg font-semibold tabular-nums text-slate-100">{value}</div>
      {detail && <div className="mt-0.5 text-xs text-slate-500">{detail}</div>}
    </div>
  );
}

const fmt = (value: number | null | undefined, digits = 2) =>
  value == null || !Number.isFinite(value) ? "—" : value.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const ago = (value: string | number | null | undefined, now: number) => {
  if (value == null) return "—";
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "—";
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  return seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3600)}h ago`;
};

function loadDisplayPrefs(): DisplayPrefs {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return DEFAULT_DISPLAY;
    const parsed = JSON.parse(saved) as Partial<DisplayPrefs>;
    return {
      compact: typeof parsed.compact === "boolean" ? parsed.compact : DEFAULT_DISPLAY.compact,
      visible: Object.fromEntries(
        (Object.keys(SECTION_LABELS) as SectionKey[]).map((key) => [
          key,
          typeof parsed.visible?.[key] === "boolean" ? parsed.visible[key] : true,
        ]),
      ) as Record<SectionKey, boolean>,
    };
  } catch {
    return DEFAULT_DISPLAY;
  }
}

export default function Dashboard({ authMode }: { authMode: "token" | "open" }) {
  const [snapshot, setSnapshot] = useState<S>(null);
  const [error, setError] = useState("");
  const [display, setDisplay] = useState<DisplayPrefs>(DEFAULT_DISPLAY);
  const [displayReady, setDisplayReady] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/state", { cache: "no-store" });
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (!response.ok) throw new Error(`State request failed (${response.status})`);
      setSnapshot(await response.json());
      setError("");
    } catch {
      setError("State unavailable — retrying…");
    }
  }, []);

  useEffect(() => {
    const hydrate = window.setTimeout(() => {
      setDisplay(loadDisplayPrefs());
      setDisplayReady(true);
    }, 0);
    return () => window.clearTimeout(hydrate);
  }, []);

  useEffect(() => {
    if (displayReady) localStorage.setItem(STORAGE_KEY, JSON.stringify(display));
  }, [display, displayReady]);

  useEffect(() => {
    const initial = window.setTimeout(load, 0);
    const poll = window.setInterval(load, 3000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(poll);
    };
  }, [load]);

  async function engageKillSwitch() {
    if (!confirm("Engage the kill switch? Execution will remain blocked until released on the host.")) return;
    await fetch("/api/kill", { method: "POST" });
    await load();
  }

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    window.location.href = "/login";
  }

  if (!snapshot) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#05080d] p-6 text-sm text-cyan-100">
        <div className="text-center">
          <p className="font-semibold tracking-wide">XRPL SENTINEL</p>
          <p className="mt-2 text-slate-500">{error || "Loading operator console…"}</p>
        </div>
      </main>
    );
  }

  const radar = snapshot.radar;
  const watchdog = snapshot.watchdog;
  const risk = snapshot.risk;
  const modules = snapshot.modules ?? {};
  const now = snapshot.now as number;
  const setSectionVisible = (key: SectionKey, visible: boolean) =>
    setDisplay((current) => ({ ...current, visible: { ...current.visible, [key]: visible } }));
  const panelSpacing = display.compact ? "space-y-3" : "space-y-5";

  return (
    <main className="min-h-screen bg-[#05080d] text-slate-200">
      <header className="sticky top-0 z-30 border-b border-cyan-950 bg-[#05080d]/95 shadow-[0_8px_30px_rgba(0,0,0,0.35)] backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-xl border border-cyan-400/30 bg-cyan-400/10 text-xs font-black text-cyan-200">XS</div>
            <div>
              <h1 className="text-sm font-black tracking-[0.16em] text-white">XRPL SENTINEL</h1>
              <p className="text-[10px] uppercase tracking-[0.13em] text-slate-500">Read-only operator console</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge>DRY-RUN</Badge>
            <Badge tone={radar?.simulated ? "warn" : "info"}>{radar?.simulated ? "SIM FEED" : "PUBLIC FEED"}</Badge>
            <Badge>{risk?.network ?? "network —"}</Badge>
            <Badge tone={watchdog?.overall === "ok" ? "ok" : watchdog?.overall === "down" ? "down" : "warn"}>health {watchdog?.overall ?? "—"}</Badge>
            <Badge tone={risk?.kill?.engaged ? "down" : "ok"}>{risk?.kill?.engaged ? "KILL ENGAGED" : "KILL OFF"}</Badge>
            {authMode === "token" && !risk?.kill?.engaged && (
              <button onClick={engageKillSwitch} className="rounded-full border border-rose-500/30 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-rose-300 hover:bg-rose-500/10">
                Engage kill
              </button>
            )}
            {authMode === "token" && (
              <button onClick={logout} className="rounded-full border border-slate-700 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 hover:border-slate-500">
                Log out
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1600px] space-y-5 px-4 py-5 sm:px-6">
        {(error || (radar?.simulated) || authMode === "open" || risk?.kill?.engaged) && (
          <div className="space-y-2">
            {error && <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">{error}</p>}
            {radar?.simulated && <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">SIM feed is active. Data is simulated, read-only, and not execution eligible.</p>}
            {authMode === "open" && <p className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-sm text-sky-100">Open local mode. Set SENTINEL_WEB_TOKEN before exposing this dashboard remotely.</p>}
            {risk?.kill?.engaged && <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-100">Kill switch engaged{risk.kill.reason ? `: ${risk.kill.reason}` : ""}. Release is host-only.</p>}
          </div>
        )}

        <details className="group rounded-2xl border border-slate-800 bg-[#090e16]">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-xs font-bold uppercase tracking-[0.14em] text-slate-300">
            <span>Display</span><span className="text-slate-500 group-open:hidden">Show preferences</span><span className="hidden text-slate-500 group-open:inline">Hide preferences</span>
          </summary>
          <div className={`grid gap-4 border-t border-slate-800 px-4 ${display.compact ? "py-3" : "py-4"} md:grid-cols-[220px_1fr]`}>
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-800 px-3 py-2 text-sm text-slate-300">
              Compact layout
              <input
                type="checkbox"
                checked={display.compact}
                onChange={(event) => setDisplay((current) => ({ ...current, compact: event.target.checked }))}
                className="accent-cyan-400"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(SECTION_LABELS) as SectionKey[]).map((key) => (
                <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 px-3 py-2 text-xs text-slate-400">
                  <input
                    type="checkbox"
                    checked={display.visible[key]}
                    onChange={(event) => setSectionVisible(key, event.target.checked)}
                    className="accent-cyan-400"
                  />
                  {SECTION_LABELS[key]}
                </label>
              ))}
            </div>
          </div>
          <p className="px-4 pb-3 text-[10px] text-slate-600">Display preferences are saved in this browser only.</p>
        </details>

        <div className={panelSpacing}>
          {display.visible.market && (
            <section className="space-y-3">
              <div>
                <h2 className="text-xs font-black uppercase tracking-[0.2em] text-cyan-300">Market</h2>
                <p className="mt-1 text-xs text-slate-600">Radar context, feed health, and risk limits.</p>
              </div>
              <div className="grid gap-3 xl:grid-cols-3">
                <Panel title="Radar" status={<Badge tone={radar?.status === "live" ? "ok" : "warn"}>{radar?.status ?? "starting"}</Badge>} compact={display.compact}>
                  <div className={`grid grid-cols-2 ${display.compact ? "gap-3" : "gap-5"}`}>
                    <Metric label="BTC / CEX" value={fmt(radar?.prices?.btc, 0)} detail={radar?.moves ? `${fmt(radar.moves.btcBps, 1)} bps` : "collecting"} />
                    <Metric label="XRP / CEX" value={fmt(radar?.prices?.xrp, 4)} detail={radar?.moves ? `${fmt(radar.moves.xrpBps, 1)} bps` : "collecting"} />
                    <Metric label="XRP / DEX" value={fmt(radar?.prices?.dex, 4)} detail={radar?.moves ? `${fmt(radar.moves.dexBps, 1)} bps` : "collecting"} />
                    <Metric label="DEX spread" value={radar?.prices?.dexSpreadBps == null ? "—" : `${fmt(radar.prices.dexSpreadBps, 1)} bps`} />
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2 text-xs text-slate-500">
                    <span>OOS samples: {radar?.edge?.n ?? 0}</span><span>·</span><span>pending: {radar?.pending ?? 0}</span>
                    <span>·</span><span>verdict: {radar?.edge?.verdict?.replace("_", " ") ?? "—"}</span>
                  </div>
                  {radar?.edge?.reason && <p className="mt-2 text-xs leading-relaxed text-slate-500">{radar.edge.reason}</p>}
                </Panel>

                <Panel title="Watchdog" status={<Badge tone={watchdog?.overall === "ok" ? "ok" : "warn"}>{watchdog?.overall ?? "starting"}</Badge>} compact={display.compact}>
                  <ul className={display.compact ? "space-y-2" : "space-y-3"}>
                    {watchdog?.feeds && (["cex", "dex"] as const).map((key) => {
                      const feed = watchdog.feeds[key];
                      return (
                        <li key={key} className="flex items-start justify-between gap-3">
                          <span className="text-sm text-slate-300">{key === "cex" ? "CEX feed" : "XRPL feed"}</span>
                          <span className="text-right"><Badge tone={feed.level === "ok" ? "ok" : feed.level === "down" ? "down" : "warn"}>{feed.code}</Badge><span className="mt-1 block max-w-56 text-xs text-slate-500">{feed.detail}</span></span>
                        </li>
                      );
                    })}
                    <li className="flex justify-between text-sm"><span className="text-slate-400">Database</span><Badge tone={watchdog?.db === "ok" ? "ok" : "warn"}>{watchdog?.db ?? "—"}</Badge></li>
                    <li className="flex justify-between text-sm"><span className="text-slate-400">Push alerts</span><span className="text-slate-300">{snapshot.push?.ntfy ? "on" : "off"}</span></li>
                  </ul>
                </Panel>

                <Panel title="Risk" status={<Badge>read-only</Badge>} compact={display.compact}>
                  <div className="grid grid-cols-2 gap-4">
                    <Metric label="Used this hour" value={fmt(risk?.usage?.tradesLastHour, 0)} detail={`limit ${fmt(risk?.limits?.maxTradesPerHour, 0)}`} />
                    <Metric label="Daily XRP" value={fmt(risk?.usage?.xrpLast24h, 2)} detail={`limit ${fmt(risk?.limits?.maxDailyXrp, 2)} XRP`} />
                    <Metric label="Per-action cap" value={`${fmt(risk?.limits?.maxTradeXrp, 2)} XRP`} />
                    <Metric label="Free reserve" value={`${fmt(risk?.limits?.minFreeReserveXrp, 2)} XRP`} />
                  </div>
                  <p className="mt-4 border-t border-slate-800 pt-3 text-xs text-slate-500">Execution mode: {risk?.executionMode?.replace("_", " ") ?? "dry-run"} · mainnet {risk?.mainnetAllowedByHost ? "host-enabled" : "locked"}</p>
                </Panel>
              </div>
            </section>
          )}

          {display.visible.portfolio && (
            <Panel title="Portfolio" description="Watch-only accounts and blended balances." status={<Badge tone={modules.portfolio ? "info" : "mute"}>{modules.portfolio ? `${modules.portfolio.accounts?.length ?? 0} accounts` : "no snapshot"}</Badge>} compact={display.compact}>
              {modules.portfolio ? (
                <>
                  <div className={`grid grid-cols-2 gap-4 md:grid-cols-4 ${display.compact ? "" : "xl:grid-cols-6"}`}>
                    <Metric label="Total XRP" value={fmt(modules.portfolio.aggregate?.blended?.totalXrp, 4)} />
                    <Metric label="Free XRP" value={fmt(modules.portfolio.aggregate?.blended?.freeXrp, 4)} />
                    <Metric label="Watch total" value={fmt(modules.portfolio.aggregate?.watch?.totalXrp, 4)} />
                    <Metric label="Slot total" value={fmt(modules.portfolio.aggregate?.slots?.totalXrp, 4)} />
                    <Metric label="Locked reserve" value={fmt(modules.portfolio.aggregate?.blended?.lockedReserveXrp, 4)} />
                    <Metric label="Unpriced assets" value={modules.portfolio.aggregate?.blended?.unpricedCount ?? 0} />
                  </div>
                  {modules.portfolio.accounts?.length ? (
                    <div className="mt-4 overflow-x-auto rounded-xl border border-slate-800">
                      <table className="w-full min-w-[600px] text-left text-xs">
                        <thead className="bg-slate-900/80 text-[10px] uppercase tracking-wider text-slate-500">
                          <tr><th className="px-3 py-2">Account</th><th className="px-3 py-2">Network</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Status</th><th className="px-3 py-2 text-right">Total XRP</th><th className="px-3 py-2 text-right">Free XRP</th></tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {modules.portfolio.accounts.map((account: S) => (
                            <tr key={`${account.network}:${account.address}`} className="text-slate-300">
                              <td className="px-3 py-3"><div className="font-medium text-slate-100">{account.label || "Unlabeled"}</div><div className="mt-1 max-w-xs truncate text-[10px] text-slate-600">{account.address}</div>{account.error && <div className="mt-1 text-amber-300">{account.error}</div>}</td>
                              <td className="px-3 py-3">{account.network}</td><td className="px-3 py-3">{account.kind}</td>
                              <td className="px-3 py-3"><Badge tone={account.status === "ok" ? "ok" : account.status === "error" || account.status === "stale" ? "warn" : "mute"}>{account.status}</Badge></td>
                              <td className="px-3 py-3 text-right tabular-nums">{fmt(account.totalXrp, 4)}</td><td className="px-3 py-3 text-right tabular-nums">{fmt(account.freeXrp, 4)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : <p className="mt-4 rounded-lg border border-slate-800 bg-slate-900/40 p-3 text-sm text-slate-500">No watched account data is available.</p>}
                  {modules.portfolio.note && <p className="mt-3 text-xs text-amber-200">{modules.portfolio.note}</p>}
                  {modules.portfolio.aggregate?.missingAccounts?.length > 0 && <p className="mt-2 text-xs text-amber-200">Unavailable accounts: {modules.portfolio.aggregate.missingAccounts.join(", ")}</p>}
                  <p className="mt-3 text-[10px] text-slate-600">Updated {ago(modules.portfolio.ts, now)} · {modules.portfolio.aggregate?.byAsset?.length ?? 0} asset groups</p>
                </>
              ) : <p className="text-sm text-slate-500">No portfolio snapshot is available.</p>}
            </Panel>
          )}

          {display.visible.scanner && (
            <Panel title="Scanner" description="Ranked public-market candidates; informational scores only." status={<Badge tone="info">{modules.scanner?.ranked?.length ?? 0} ranked</Badge>} compact={display.compact}>
              {modules.scanner?.ranked?.length ? (
                <div className="overflow-x-auto rounded-xl border border-slate-800">
                  <table className="w-full min-w-[560px] text-left text-xs">
                    <thead className="bg-slate-900/80 text-[10px] uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2">Rank</th><th className="px-3 py-2">Market</th><th className="px-3 py-2 text-right">Score</th><th className="px-3 py-2 text-right">Spread</th><th className="px-3 py-2 text-right">Depth XRP</th><th className="px-3 py-2">Flag</th></tr></thead>
                    <tbody className="divide-y divide-slate-800">{modules.scanner.ranked.slice(0, 10).map((row: S) => (
                      <tr key={row.key} className="text-slate-300"><td className="px-3 py-3 text-slate-500">{row.rank}</td><td className="px-3 py-3 font-medium text-slate-100">{row.label}</td><td className="px-3 py-3 text-right tabular-nums">{fmt(row.score, 4)}</td><td className="px-3 py-3 text-right tabular-nums">{row.spreadBps == null ? "—" : `${fmt(row.spreadBps, 1)} bps`}</td><td className="px-3 py-3 text-right tabular-nums">{fmt(row.depthXrp, 1)}</td><td className="px-3 py-3 text-slate-500">{row.flag ?? "—"}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
              ) : <p className="text-sm text-slate-500">{modules.scanner?.note ?? "No scanner snapshot is available."}</p>}
              {modules.scanner?.asOf && <p className="mt-3 text-[10px] text-slate-600">As of {ago(modules.scanner.asOf, now)}</p>}
            </Panel>
          )}

          {display.visible.learner && (
            <Panel title="Learner" description="Read-only model and observation status." status={<Badge tone={modules.learner?.gateOpen ? "ok" : "mute"}>{modules.learner?.gateOpen ? "gate open" : "gate closed"}</Badge>} compact={display.compact}>
              {modules.learner ? (
                <>
                  <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                    <Metric label="Active model" value={modules.learner.active ? `v${modules.learner.active.version}` : "none"} />
                    <Metric label="Status" value={modules.learner.status ?? "—"} />
                    <Metric label="Labelled" value={modules.learner.data?.labelled ?? 0} />
                    <Metric label="Unresolved" value={modules.learner.data?.unresolved ?? 0} />
                  </div>
                  <p className="mt-4 text-xs leading-relaxed text-slate-500">{modules.learner.data?.lastTrainNote ?? "No learner status available."}</p>
                </>
              ) : <p className="text-sm text-slate-500">No learner snapshot is available.</p>}
            </Panel>
          )}

          {display.visible.briefing && (
            <Panel title="Briefing" description="Summary of data already present in Sentinel state." status={<Badge>{modules.briefing?.sources?.length ?? 0} sources</Badge>} compact={display.compact}>
              {modules.briefing?.highlights?.length ? (
                <ul className="divide-y divide-slate-800">
                  {modules.briefing.highlights.map((item: S) => <li key={`${item.source}:${item.title}`} className="py-3 first:pt-0 last:pb-0"><div className="text-sm font-medium text-slate-200">{item.title}</div><div className="mt-1 text-xs leading-relaxed text-slate-500">{item.detail}</div></li>)}
                </ul>
              ) : <p className="text-sm text-slate-500">{modules.briefing?.note ?? "No briefing snapshot is available."}</p>}
              <p className="mt-3 text-[10px] text-slate-600">Predictability: {modules.briefing?.predictability?.state ?? "unavailable"}</p>
            </Panel>
          )}

          {display.visible.recipes && (
            <Panel title="Recipes" description="Static review catalog; display only." status={<Badge>catalog only</Badge>} compact={display.compact}>
              {modules.recipes?.entries?.length ? <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{modules.recipes.entries.map((entry: S) => (
                <article key={entry.id} className="rounded-xl border border-slate-800 bg-slate-900/30 p-3"><h3 className="text-sm font-semibold text-slate-200">{entry.title}</h3><p className="mt-1 text-xs leading-relaxed text-slate-500">{entry.description}</p><p className="mt-2 text-[10px] uppercase tracking-wider text-slate-600">Source: {entry.source}</p></article>
              ))}</div> : <p className="text-sm text-slate-500">No catalog entries are available.</p>}
              <p className="mt-3 text-[10px] text-slate-600">Catalog entries cannot be run or armed.</p>
            </Panel>
          )}

          {display.visible.execution && (
            <section className="space-y-3">
              <div><h2 className="text-xs font-black uppercase tracking-[0.2em] text-amber-300">Execution status</h2><p className="mt-1 text-xs text-slate-600">Informational only. No order or signing controls are available.</p></div>
              <div className="grid gap-3 lg:grid-cols-2">
                <Panel title="Autotrade" description="Dry-run plan only · cannot send." status={<Badge tone="warn">dry-run · disabled</Badge>} compact={display.compact}>
                  <p className="text-sm font-semibold text-slate-200">{modules.autotrade?.status ?? "deferred"} · {modules.autotrade?.mode ?? "dry-run"}</p>
                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs text-slate-400"><span>Market: {modules.autotrade?.plan?.market ?? "—"}</span><span>Score: {fmt(modules.autotrade?.plan?.score, 4)}</span><span>Spread: {modules.autotrade?.plan?.spreadBps == null ? "—" : `${fmt(modules.autotrade.plan.spreadBps, 1)} bps`}</span><span>Action: none</span></div>
                  <p className="mt-3 text-xs leading-relaxed text-slate-500">{modules.autotrade?.plan?.reason ?? "No scanner row."}</p>
                  {modules.autotrade?.note && <p className="mt-2 text-[10px] text-slate-600">{modules.autotrade.note}</p>}
                </Panel>
                <Panel title="Maker" description="Existing paper data may be displayed; placement is disabled." status={<Badge tone="warn">disabled</Badge>} compact={display.compact}>
                  <p className="text-sm font-semibold text-slate-200">{modules.maker?.status ?? "disabled"} · {modules.maker?.mode ?? "paper-read-only"}</p>
                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs text-slate-400"><span>Paper fills: {modules.maker?.fills ?? 0}</span><span>Paper marks: {modules.maker?.marks ?? 0}</span></div>
                  <p className="mt-3 text-xs leading-relaxed text-slate-500">{modules.maker?.note ?? "Maker placement is disabled."}</p>
                </Panel>
              </div>
            </section>
          )}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-900 pt-4 text-[10px] text-slate-600">
          <span>Hub up {ago(snapshot.hub?.startedAt, now)} · organs: {snapshot.hub?.organs?.map((organ: S) => organ.id).join(", ") ?? "—"}</span>
          <span>Refreshing every 3 seconds · display preferences stored locally</span>
        </footer>
      </div>
    </main>
  );
}
