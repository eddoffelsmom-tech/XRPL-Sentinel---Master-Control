"use client";

import { useCallback, useEffect, useState } from "react";

interface OrganInfo {
  id: string;
  name: string;
  description: string;
  status: "running" | "backoff" | "stopped";
  lastBeat: number | null;
  restarts: number;
  lastError: string | null;
}
interface Decision {
  at: number;
  alertId: number;
  action: string;
  reason: string;
  status?: string;
  txHash?: string;
}
interface AutoTradeState {
  enabled: boolean;
  network: string;
  recipe: string;
  xrp: number;
  signer: { kind: string; live: boolean };
  counts: { ignored: number; skipped: number; submitted: number };
  decisions: Decision[];
  lastPanic: { at: number; detail: string } | null;
}
interface RecipeRow {
  id: string;
  name: string;
  armed: boolean;
  kind: string;
  sides: string;
  network: string;
  xrp: number;
  rungs: number;
  maxLeadBps: number;
  maxQuoteAgeS: number;
  oneShot: boolean;
  expiresAt: string | null;
  disarmedReason: string | null;
  lastFiredAt: string | null;
}
interface RecipesState {
  items: RecipeRow[];
  quoteAgeS: number | null;
  events: { at: number; recipeId: string; action: string; reason: string; status?: string }[];
}
interface TradeRow {
  id: number;
  ts: string;
  origin: string;
  recipe: string;
  network: string;
  side: string | null;
  xrp: number;
  status: string;
  detail: string | null;
  txHash: string | null;
}
interface Snapshot {
  ts: number;
  authMode: "token" | "open";
  kill: { engaged: boolean; reason?: string; by?: string; at?: string };
  organs: OrganInfo[];
  states: { autotrade?: AutoTradeState; recipes?: RecipesState; [k: string]: unknown };
  trades: TradeRow[];
}

const STATUS_STYLE: Record<string, string> = {
  executed: "bg-emerald-500/15 text-emerald-300",
  simulated: "bg-sky-500/15 text-sky-300",
  blocked: "bg-amber-500/15 text-amber-300",
  failed: "bg-rose-500/15 text-rose-300",
  running: "bg-emerald-500/15 text-emerald-300",
  backoff: "bg-amber-500/15 text-amber-300",
  stopped: "bg-slate-500/20 text-slate-300",
};

function Pill({ children, tone }: { children: React.ReactNode; tone?: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[tone ?? ""] ?? "bg-slate-700/60 text-slate-200"}`}>{children}</span>;
}

function Card({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

const ago = (ms: number | null, now: number) => (ms === null ? "—" : `${Math.max(0, Math.round((now - ms) / 1000))}s ago`);

/** Read-only execution status panel (Group A): signer mode, auto-trade, armed recipes, audit tail. */
function ExecutionPanel({ snap }: { snap: Snapshot }) {
  const at = snap.states.autotrade;
  const rc = snap.states.recipes;
  return (
    <Card
      title="Execution"
      right={
        at ? (
          <div className="flex gap-2">
            <Pill tone={at.signer.live ? "failed" : "simulated"}>{at.signer.live ? `LIVE · ${at.signer.kind}` : "DRY-RUN"}</Pill>
            <Pill>{at.network}</Pill>
          </div>
        ) : null
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xs font-semibold text-slate-400">Auto-trade</h3>
          {at ? (
            <>
              <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                <Pill tone={at.enabled ? "running" : "stopped"}>{at.enabled ? "enabled" : "disabled"}</Pill>
                <span className="text-slate-300">
                  {at.recipe} · {at.xrp} XRP
                </span>
                <span className="text-xs text-slate-500">
                  submitted {at.counts.submitted} · skipped {at.counts.skipped} · ignored {at.counts.ignored}
                </span>
              </div>
              {at.lastPanic && <p className="mb-2 text-xs text-amber-300">Panic-cancel: {at.lastPanic.detail}</p>}
              <ul className="space-y-1 text-xs">
                {at.decisions.slice(0, 5).map((d, i) => (
                  <li key={i} className="rounded-lg bg-slate-800/60 p-2">
                    <div className="flex items-center gap-2">
                      <Pill tone={d.status ?? (d.action === "skipped" ? "blocked" : undefined)}>{d.status ?? d.action}</Pill>
                      <span className="text-slate-500">alert #{d.alertId} · {ago(d.at, snap.ts)}</span>
                    </div>
                    <p className="mt-1 break-words text-slate-300">{d.reason}</p>
                  </li>
                ))}
                {at.decisions.length === 0 && <li className="text-slate-500">No alerts handled yet.</li>}
              </ul>
            </>
          ) : (
            <p className="text-sm text-slate-500">Engine not started.</p>
          )}
        </div>

        <div>
          <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-400">
            Armed recipes
            {rc?.quoteAgeS != null && <span className="font-normal text-slate-500">quote age {rc.quoteAgeS.toFixed(1)}s</span>}
          </h3>
          {rc && rc.items.length > 0 ? (
            <ul className="space-y-1 text-xs">
              {rc.items.map((r) => (
                <li key={r.id} className="rounded-lg bg-slate-800/60 p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone={r.armed ? "running" : "stopped"}>{r.armed ? "ARMED" : "disarmed"}</Pill>
                    <span className="font-medium text-slate-200">{r.name}</span>
                    <span className="text-slate-500">
                      {r.kind}{r.kind === "ladder" ? `×${r.rungs}` : ""} · {r.xrp} XRP · {r.sides} · {r.network}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-400">
                    max lead {r.maxLeadBps}bps · max quote age {r.maxQuoteAgeS}s{r.oneShot ? " · one-shot" : ""}
                    {r.disarmedReason ? ` · ${r.disarmedReason}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">No recipes configured.</p>
          )}
          {rc && rc.events.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs text-slate-400">
              {rc.events.slice(0, 4).map((e, i) => (
                <li key={i} className="break-words">
                  <span className="text-slate-500">{ago(e.at, snap.ts)}</span> {e.recipeId}: {e.action} — {e.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <h3 className="mb-2 mt-4 text-xs font-semibold text-slate-400">Audit log (append-only)</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1 pr-3">#</th>
              <th className="pr-3">When</th>
              <th className="pr-3">Origin</th>
              <th className="pr-3">Trade</th>
              <th className="pr-3">Status</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {snap.trades.map((t) => (
              <tr key={t.id} className="border-t border-slate-800 align-top">
                <td className="py-1 pr-3 text-slate-500">{t.id}</td>
                <td className="pr-3 whitespace-nowrap text-slate-400">{new Date(t.ts).toLocaleTimeString()}</td>
                <td className="pr-3">{t.origin}</td>
                <td className="pr-3 whitespace-nowrap">
                  {t.side ?? "—"} {t.xrp} · {t.recipe}
                </td>
                <td className="pr-3"><Pill tone={t.status}>{t.status}</Pill></td>
                <td className="max-w-[28rem] break-words text-slate-400">{t.detail}</td>
              </tr>
            ))}
            {snap.trades.length === 0 && (
              <tr>
                <td colSpan={6} className="py-3 text-slate-500">No trades or blocked intents recorded yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default function Dashboard() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const tokenQuery = () => {
    const t = new URLSearchParams(window.location.search).get("token");
    return t ? `?token=${encodeURIComponent(t)}` : "";
  };

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/state${tokenQuery()}`, { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 401 ? "Unauthorized — open this page with ?token=…" : `HTTP ${r.status}`);
      setSnap((await r.json()) as Snapshot);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);

  async function engageKill() {
    if (!window.confirm("Engage the KILL SWITCH? All trading stops until an operator releases it.")) return;
    setBusy(true);
    try {
      await fetch(`/api/kill${tokenQuery()}`, { method: "POST", body: JSON.stringify({ reason: "engaged from web UI" }) });
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">XRPL Sentinel</h1>
          <p className="text-xs text-slate-500">
            Read-only status · {snap ? `auth: ${snap.authMode}` : "connecting…"}
            {snap?.authMode === "open" && " (set SENTINEL_WEB_TOKEN to require a token)"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {snap && (snap.kill.engaged ? <Pill tone="failed">KILL ENGAGED{snap.kill.reason ? `: ${snap.kill.reason}` : ""}</Pill> : <Pill tone="running">kill clear</Pill>)}
          <button
            onClick={engageKill}
            disabled={busy || snap?.kill.engaged}
            className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
          >
            Engage kill
          </button>
        </div>
      </header>

      {err && <p className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-300">{err}</p>}

      {snap && (
        <>
          <Card title="Organs">
            <ul className="grid gap-2 sm:grid-cols-2">
              {snap.organs.map((o) => (
                <li key={o.id} className="rounded-lg bg-slate-800/60 p-3 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-200">{o.name}</span>
                    <Pill tone={o.status}>{o.status}</Pill>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">{o.description}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    beat {ago(o.lastBeat, snap.ts)} · restarts {o.restarts}
                    {o.lastError ? ` · ${o.lastError}` : ""}
                  </p>
                </li>
              ))}
              {snap.organs.length === 0 && <li className="text-sm text-slate-500">No organs registered.</li>}
            </ul>
          </Card>
          <ExecutionPanel snap={snap} />
        </>
      )}
    </main>
  );
}
