"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type {
  Alert,
  BriefingSnapshot,
  LearnerSnapshot,
  OrganInfo,
  Predictability,
  RadarSnapshot,
  ScannerSnapshot,
} from "@/lib/sentinel/types";

interface StateResponse {
  now: number;
  mode: "token" | "open";
  organs: OrganInfo[];
  state: { radar?: RadarSnapshot; learner?: LearnerSnapshot; briefing?: BriefingSnapshot; scanner?: ScannerSnapshot };
  alerts: Alert[];
}

const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "–" : `${(x * 100).toFixed(d)}%`);
const num = (x: number | null | undefined, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? "–" : x.toFixed(d));
const compact = (x: number | null | undefined) =>
  x === null || x === undefined ? "–" : Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(x);
function ago(ts: number | null | undefined, now: number) {
  if (!ts) return "never";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 172800) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
function until(ts: number, now: number) {
  const d = ts - now;
  const a = Math.abs(d);
  const t = a < 3_600_000 ? `${Math.round(a / 60000)}m` : a < 172_800_000 ? `${Math.round(a / 3_600_000)}h` : `${Math.round(a / 86_400_000)}d`;
  return d < 0 ? `${t} overdue` : `in ${t}`;
}

type Tone = "ok" | "warn" | "bad" | "mute" | "info";
const TONES: Record<Tone, string> = {
  ok: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  warn: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  bad: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
  mute: "bg-slate-500/15 text-slate-300 ring-slate-500/30",
  info: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
};
function Chip({ tone = "mute", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${TONES[tone]}`}>{children}</span>;
}
function Card({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-white/10 bg-slate-900/70 p-4 shadow-lg backdrop-blur">
      <header className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">{title}</h2>
        {right}
      </header>
      {children}
    </section>
  );
}
function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className="truncate text-base font-semibold text-slate-100">{value}</div>
      {sub ? <div className="text-[11px] text-slate-500">{sub}</div> : null}
    </div>
  );
}

/* ───────── Briefing ───────── */
const PRED_TONE: Record<Predictability["state"], Tone> = { ready: "ok", quiet: "mute", no_model: "warn", stale: "mute" };

function PredictabilityPanel({ p }: { p: Predictability }) {
  return (
    <div className="rounded-xl border border-white/10 bg-slate-950/60 p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-medium text-slate-400">Predictability (learner)</span>
        <Chip tone={PRED_TONE[p.state]}>{p.state.replace("_", " ")}</Chip>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <Stat label="Prob." value={p.probability !== null ? pct(p.probability, 0) : "quiet"} />
        <Stat label="n" value={p.n ?? "–"} />
        <Stat label="WF hit" value={pct(p.wfHitRate)} sub={`low ${pct(p.wilsonLow)}`} />
        <Stat label="Baseline" value={pct(p.baseline)} sub={p.modelVersion ? `model v${p.modelVersion}` : undefined} />
      </div>
      <p className="mt-2 text-[11px] leading-snug text-slate-500">{p.note}</p>
    </div>
  );
}

function BriefingCard({ b, now }: { b?: BriefingSnapshot; now: number }) {
  if (!b) return <Card title="Briefing"><p className="text-sm text-slate-500">Starting…</p></Card>;
  return (
    <Card title="Briefing" right={<span className="text-[11px] text-slate-500">{b.newsTotal} stories stored</span>}>
      <PredictabilityPanel p={b.predictability} />
      <div className="mt-3 flex flex-wrap gap-1.5">
        {b.context.assets.map((a) => (
          <Chip key={a} tone={b.context.held.includes(a) ? "ok" : b.context.fromAlerts.includes(a) || b.context.fromAudit.includes(a) ? "info" : "mute"}>
            {a}
            {b.context.held.includes(a) ? " · held" : b.context.fromAlerts.includes(a) ? " · alert" : b.context.fromAudit.includes(a) ? " · audit" : ""}
          </Chip>
        ))}
      </div>
      <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Headlines</h3>
      {b.headlines.length === 0 ? (
        <p className="text-sm text-slate-500">No relevant stories yet.</p>
      ) : (
        <ul className="space-y-2.5">
          {b.headlines.map((h) => (
            <li key={h.id} className="text-sm">
              <a href={h.url} target="_blank" rel="noopener noreferrer" className="font-medium text-slate-100 hover:text-sky-300">
                {h.title}
              </a>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                <span>{h.source}</span>
                <span>·</span>
                <span>{ago(h.publishedAt, now)}</span>
                <span className="ml-auto w-14 overflow-hidden rounded-full bg-slate-800">
                  <span className="block h-1.5 bg-sky-400" style={{ width: `${Math.round(h.relevance * 100)}%` }} />
                </span>
              </div>
              {h.reasons.length ? <div className="mt-0.5 text-[11px] text-slate-500">{h.reasons.join(" · ")}</div> : null}
            </li>
          ))}
        </ul>
      )}
      <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Calendar & reminders</h3>
      {b.events.length === 0 ? (
        <p className="text-sm text-slate-500">Nothing scheduled.</p>
      ) : (
        <ul className="space-y-1">
          {b.events.map((e) => (
            <li key={e.id} className="flex items-start justify-between gap-2 text-sm">
              <span className="text-slate-200">{e.title}</span>
              <Chip tone={e.overdue ? "warn" : "mute"}>{until(e.dueAt, now)}</Chip>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {b.feeds.map((f) => (
          <span key={f.name} title={f.error ?? ""}>
            <Chip tone={f.ok ? "ok" : "bad"}>{f.name}</Chip>
          </span>
        ))}
      </div>
    </Card>
  );
}

/* ───────── Learner ───────── */
const STATUS_TONE: Record<string, Tone> = { active: "ok", rejected: "mute", retired: "mute", rolled_back: "warn", candidate: "info" };

function LearnerCard({ l, now }: { l?: LearnerSnapshot; now: number }) {
  if (!l) return <Card title="Learner"><p className="text-sm text-slate-500">Starting…</p></Card>;
  const a = l.active;
  return (
    <Card title="Learner" right={<Chip tone={l.gateOpen ? "ok" : "mute"}>{l.gateOpen ? "gate open" : "staying quiet"}</Chip>}>
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Labelled" value={l.data.labelled} sub={`${l.data.unresolved} pending`} />
        <Stat label="Model" value={a ? `v${a.version}` : "none"} sub={a ? ago(a.createdAt, now) : l.status.replace("_", " ")} />
        <Stat label="Threshold" value={pct(l.threshold, 0)} />
      </div>
      {a ? (
        <div className="mt-3 grid grid-cols-4 gap-2 rounded-xl border border-white/10 bg-slate-950/60 p-3">
          <Stat label="OOS n" value={a.oosN} sub={`${a.folds} folds`} />
          <Stat label="Picked" value={a.selectedN} />
          <Stat label="Hit" value={pct(a.hitRate)} sub={`low ${pct(a.wilsonLow)}`} />
          <Stat label="Base" value={pct(a.baseline)} sub={`Brier ${num(a.brier, 3)}`} />
        </div>
      ) : null}
      <p className="mt-2 text-[11px] text-slate-500">
        Last training {ago(l.data.lastTrainAt, now)}: {l.data.lastTrainNote}
      </p>
      {l.latest ? (
        <p className="mt-1 text-[11px] text-slate-400">
          Latest call: <b>{l.latest.decision}</b> ({l.latest.reason}) p={l.latest.probability !== null ? pct(l.latest.probability, 0) : "–"} · {ago(l.latest.ts, now)}
        </p>
      ) : null}

      <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Shadow decisions (live only)</h3>
      {l.shadow.length === 0 ? (
        <p className="text-sm text-slate-500">No calls logged yet.</p>
      ) : (
        <table className="w-full text-left text-xs">
          <thead className="text-slate-500">
            <tr><th className="py-1 font-medium">Decision</th><th className="font-medium">n</th><th className="font-medium">Resolved</th><th className="font-medium">Hit rate</th></tr>
          </thead>
          <tbody>
            {l.shadow.map((s) => (
              <tr key={s.decision} className="border-t border-white/5 text-slate-300">
                <td className="py-1">{s.decision}</td><td>{s.n}</td><td>{s.resolved}</td><td>{s.resolved ? pct(s.hits / s.resolved) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Model versions</h3>
      {l.versions.length === 0 ? (
        <p className="text-sm text-slate-500">None yet.</p>
      ) : (
        <ul className="space-y-1">
          {l.versions.slice(0, 5).map((v) => (
            <li key={v.id} className="flex items-center justify-between gap-2 text-xs text-slate-300">
              <span>v{v.version} · n={v.trainN} · hit {pct(v.hitRate)}</span>
              <Chip tone={STATUS_TONE[v.status] ?? "mute"}>{v.status.replace("_", " ")}</Chip>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ───────── Scanner ───────── */
function ScannerCard({ s, now }: { s?: ScannerSnapshot; now: number }) {
  if (!s) return <Card title="Scanner"><p className="text-sm text-slate-500">Starting…</p></Card>;
  return (
    <Card title="Scanner" right={<span className="text-[11px] text-slate-500">next: {s.nextKey?.split(":")[0].slice(0, 8) ?? "–"}</span>}>
      <ul className="space-y-2">
        {s.ranked.map((r) => (
          <li key={r.key} className="rounded-xl border border-white/10 bg-slate-950/60 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
                <span className="text-slate-500">#{r.rank}</span>
                {r.label}
              </div>
              <div className="flex items-center gap-1.5">
                {r.flag === "blowout" ? <Chip tone="warn">spread blow-out</Chip> : null}
                {r.flag === "tightening" ? <Chip tone="info">tightening</Chip> : null}
                {r.verification.frozen ? <Chip tone="bad">frozen</Chip> : null}
                {r.verification.allowlisted ? <Chip tone="ok">allowlisted</Chip> : <Chip tone="warn">unverified</Chip>}
                {r.verification.domain ? <Chip tone="mute">domain</Chip> : null}
              </div>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-800">
              <div className="h-full bg-emerald-400" style={{ width: `${Math.round(r.score * 100)}%` }} />
            </div>
            <div className="mt-2 grid grid-cols-4 gap-2">
              <Stat label="Spread" value={r.spreadBps !== null ? `${num(r.spreadBps, 0)}bp` : "–"} sub={`typ ${r.medianSpreadBps !== null ? num(r.medianSpreadBps, 0) : "–"}`} />
              <Stat label="Depth" value={`${compact(r.depthXrp)} XRP`} />
              <Stat label="AMM" value={r.amm?.exists ? `${compact(r.amm.tvlXrp)}` : "none"} sub={r.amm?.exists ? `fee ${num(r.amm.feeBps, 0)}bp · dev ${num(r.amm.devBps, 0)}bp` : undefined} />
              <Stat label="Score" value={num(r.score * 100, 0)} sub={r.ageS !== null ? `${Math.round(r.ageS)}s old` : r.error ? "error" : "pending"} />
            </div>
            {r.error ? <p className="mt-1 truncate text-[11px] text-rose-300/80">{r.error}</p> : null}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-slate-500">{s.note} Updated {ago(s.asOf, now)}.</p>
    </Card>
  );
}

/* ───────── Radar / organs / alerts ───────── */
function RadarCard({ r }: { r?: RadarSnapshot }) {
  if (!r) return <Card title="Radar"><p className="text-sm text-slate-500">Starting…</p></Card>;
  return (
    <Card title="Radar" right={<Chip tone={r.status === "ok" ? "ok" : r.status === "simulated" ? "warn" : "mute"}>{r.status}</Chip>}>
      <div className="grid grid-cols-4 gap-2">
        <Stat label="CEX" value={r.cex ? num(r.cex.mid, 4) : "–"} sub={r.cex?.source} />
        <Stat label="DEX" value={r.dex ? num(r.dex.mid, 4) : "–"} sub={r.dex ? `${num(r.dex.spreadBps, 0)}bp spread` : undefined} />
        <Stat label="Gap" value={r.gapBps !== null ? `${num(r.gapBps, 1)}bp` : "–"} sub={r.lagS ? `lag ~${r.lagS}s` : undefined} />
        <Stat label="BTC lead" value={`${num(r.btcLeadBps, 1)}bp`} />
      </div>
      <p className="mt-2 text-[11px] text-slate-500">
        Edge gate: {r.edge.passes ? "open" : "closed"} — {r.edge.reason} (n={r.edge.n}, hit {pct(r.edge.rate)}).
      </p>
    </Card>
  );
}

function OrgansCard({ organs, alerts, now }: { organs: OrganInfo[]; alerts: Alert[]; now: number }) {
  return (
    <Card title="System">
      <ul className="space-y-1.5">
        {organs.map((o) => (
          <li key={o.id} className="flex items-center justify-between text-sm text-slate-300">
            <span>{o.name}</span>
            <span className="flex items-center gap-2 text-[11px] text-slate-500">
              {ago(o.lastBeat, now)}
              <Chip tone={o.status === "running" ? "ok" : o.status === "degraded" ? "warn" : "mute"}>{o.status}</Chip>
            </span>
          </li>
        ))}
      </ul>
      <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Recent alerts</h3>
      {alerts.length === 0 ? (
        <p className="text-sm text-slate-500">Quiet.</p>
      ) : (
        <ul className="space-y-1.5">
          {alerts.slice(0, 6).map((a) => (
            <li key={a.id} className="text-xs text-slate-300">
              <Chip tone={a.severity === "critical" ? "bad" : a.severity === "warn" ? "warn" : "mute"}>{a.source}</Chip>{" "}
              {a.title} <span className="text-slate-500">· {ago(a.ts, now)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ───────── Shell ───────── */
function Login({ onDone }: { onDone: () => void }) {
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin }) });
    if (res.ok) onDone();
    else setErr(res.status === 429 ? "Too many attempts. Try later." : "Wrong PIN/token.");
  };
  return (
    <form onSubmit={submit} className="mx-auto mt-24 w-full max-w-xs space-y-3 rounded-2xl border border-white/10 bg-slate-900 p-5">
      <h1 className="text-lg font-semibold text-slate-100">XRPL Sentinel</h1>
      <input
        type="password"
        value={pin}
        onChange={(e) => setPin(e.target.value)}
        placeholder="PIN / token"
        className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-sky-400"
      />
      {err ? <p className="text-xs text-rose-300">{err}</p> : null}
      <button className="w-full rounded-lg bg-sky-500 py-2 text-sm font-semibold text-slate-950">Unlock (read-only)</button>
    </form>
  );
}

export default function Dashboard() {
  const [data, setData] = useState<StateResponse | null>(null);
  const [error, setError] = useState<{ status: number; msg: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) setError({ status: res.status, msg: json.error ?? "error" });
      else {
        setData(json);
        setError(null);
      }
    } catch {
      setError({ status: 0, msg: "offline" });
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 3000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  if (error?.status === 401) return <Login onDone={load} />;
  if (error?.status === 403) {
    return <p className="mx-auto mt-24 max-w-sm rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">{error.msg}</p>;
  }
  if (!data) return <p className="mt-24 text-center text-sm text-slate-500">{error ? `${error.msg}…` : "Loading…"}</p>;

  const { state, now } = data;
  return (
    <div className="mx-auto w-full max-w-6xl px-3 pb-10 pt-4">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-50">XRPL Sentinel</h1>
          <p className="text-xs text-slate-500">Read-only. No signing, no trade endpoints.</p>
        </div>
        <div className="flex items-center gap-2">
          {data.mode === "open" ? <Chip tone="warn">open mode — set SENTINEL_TOKEN</Chip> : <Chip tone="ok">authenticated</Chip>}
          {error ? <Chip tone="bad">{error.msg}</Chip> : <Chip tone="mute">live · {new Date(now).toLocaleTimeString()}</Chip>}
        </div>
      </header>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-3">
          <BriefingCard b={state.briefing} now={now} />
          <OrgansCard organs={data.organs} alerts={data.alerts} now={now} />
        </div>
        <div className="space-y-3">
          <LearnerCard l={state.learner} now={now} />
          <ScannerCard s={state.scanner} now={now} />
          <RadarCard r={state.radar} />
        </div>
      </div>
    </div>
  );
}
