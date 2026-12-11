"use client";

import { useCallback, useEffect, useState } from "react";

type Level = "ok" | "warn" | "crit";
interface Snapshot {
  now: number;
  uptimeS: number;
  auth: string;
  watchdog: {
    at: number;
    overall: Level;
    issues: string[];
    db: { level: Level; detail: string };
    organs: Array<{ id: string; name: string; level: Level; detail: string; restarts: number; lastError: string | null }>;
    disks: Array<{ label: string; path: string; level: Level; freePct: number; detail: string }>;
    logs: { level: Level; path: string; detail: string };
    backup: { level: Level; status: string; detail: string; lastAt: number | null; lastFile: string | null; nextDueAt: number | null; dir: string };
    secrets: { backend: string; strength: string; level: Level };
  } | null;
  alerts: Array<{ id: number; ts: string; severity: string; title: string; body: string }>;
}
interface Slot {
  slot: string;
  records: number;
  executed: number;
}

const DOT: Record<Level, string> = { ok: "bg-emerald-400", warn: "bg-amber-400", crit: "bg-rose-500" };
const TXT: Record<Level, string> = { ok: "text-emerald-300", warn: "text-amber-300", crit: "text-rose-300" };

function Card({ title, level, children }: { title: string; level?: Level; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <h2 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
        {level && <span className={`inline-block h-2 w-2 rounded-full ${DOT[level]}`} />}
        {title}
      </h2>
      {children}
    </section>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin }) });
    if (r.ok) onDone();
    else setErr(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "login failed");
  }
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">XRPL Sentinel</h1>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <input
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          placeholder="PIN"
          className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-lg outline-none focus:border-sky-500"
        />
        <button className="rounded-xl bg-sky-600 px-4 py-3 font-medium active:bg-sky-700">Unlock</button>
        {err && <p className="text-sm text-rose-300">{err}</p>}
      </form>
    </main>
  );
}

function ExportCard() {
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slot, setSlot] = useState("*");
  const [kind, setKind] = useState("tax");
  const [year, setYear] = useState(String(new Date().getUTCFullYear()));
  useEffect(() => {
    fetch("/api/export/slots")
      .then((r) => (r.ok ? r.json() : { slots: [] }))
      .then((j: { slots: Slot[] }) => setSlots(j.slots))
      .catch(() => {});
  }, []);
  const qs = new URLSearchParams({ slot, kind });
  if (/^\d{4}$/.test(year)) qs.set("year", year);
  const field = "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm";
  return (
    <Card title="Records export (CSV, read-only)">
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-slate-400">
          Slot
          <select className={field} value={slot} onChange={(e) => setSlot(e.target.value)}>
            <option value="*">All slots</option>
            {slots.map((s) => (
              <option key={s.slot} value={s.slot}>
                {s.slot} ({s.records})
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-400">
          Kind
          <select className={field} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="tax">Tax (executed, mainnet)</option>
            <option value="audit">Audit (everything)</option>
          </select>
        </label>
        <label className="col-span-2 text-xs text-slate-400">
          Tax year (UTC, blank = all time)
          <input className={field} value={year} onChange={(e) => setYear(e.target.value)} inputMode="numeric" maxLength={4} />
        </label>
      </div>
      <a href={`/api/export/records?${qs}`} className="mt-3 block rounded-xl bg-sky-600 px-4 py-3 text-center font-medium active:bg-sky-700">
        Download CSV
      </a>
      <p className="mt-2 text-xs text-slate-500">Timestamps are UTC. Not tax advice — verify with your accountant.</p>
    </Card>
  );
}

const ago = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 129600 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};

export default function Dashboard() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/state", { cache: "no-store" });
      if (r.status === 401) return setNeedsLogin(true);
      if (!r.ok) return setError(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
      setNeedsLogin(false);
      setError("");
      setSnap((await r.json()) as Snapshot);
    } catch {
      setError("offline");
    }
  }, []);

  useEffect(() => {
    const t0 = setTimeout(load, 0);
    const t = setInterval(load, 10_000);
    return () => {
      clearTimeout(t0);
      clearInterval(t);
    };
  }, [load]);

  if (needsLogin) return <Login onDone={load} />;
  const w = snap?.watchdog;

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-3 p-4 pb-16">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">XRPL Sentinel</h1>
        {snap?.auth === "cookie" && (
          <button
            className="text-xs text-slate-400 underline"
            onClick={async () => {
              await fetch("/api/logout", { method: "POST" });
              setSnap(null);
              setNeedsLogin(true);
            }}
          >
            Lock
          </button>
        )}
      </header>
      {error && <p className="rounded-xl bg-rose-950 p-3 text-sm text-rose-200">{error}</p>}
      {!w && !error && <p className="text-sm text-slate-400">Waiting for first watchdog tick…</p>}

      {w && (
        <>
          <Card title="Overall" level={w.overall}>
            <p className={`text-lg font-medium ${TXT[w.overall]}`}>{w.overall === "ok" ? "All systems nominal" : `${w.issues.length} issue(s)`}</p>
            <ul className="mt-1 space-y-1 text-sm text-slate-300">
              {w.issues.map((i) => (
                <li key={i}>• {i}</li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-slate-500">checked {ago(w.at)} · up {Math.round((snap?.uptimeS ?? 0) / 60)} min</p>
          </Card>

          <Card title="Backup" level={w.backup.level}>
            <p className="text-sm">{w.backup.detail}</p>
            <p className="mt-1 break-all text-xs text-slate-500">
              {w.backup.lastAt ? `last: ${new Date(w.backup.lastAt).toISOString()} · ` : ""}
              dir: {w.backup.dir}
            </p>
            {w.backup.level !== "ok" && <code className="mt-2 block rounded bg-slate-950 p-2 text-xs text-sky-300">node scripts/backup.mjs</code>}
          </Card>

          <Card title="Disk" level={w.disks.reduce<Level>((a, d) => (d.level === "crit" ? "crit" : d.level === "warn" && a !== "crit" ? "warn" : a), "ok")}>
            <ul className="space-y-2 text-sm">
              {w.disks.map((d) => (
                <li key={d.label}>
                  <div className="flex justify-between">
                    <span>{d.label}</span>
                    <span className={TXT[d.level]}>{d.detail}</span>
                  </div>
                  <div className="mt-1 h-1.5 rounded bg-slate-800">
                    <div className={`h-1.5 rounded ${DOT[d.level]}`} style={{ width: `${Math.min(100, Math.max(2, 100 - d.freePct))}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Logging" level={w.logs.level}>
            <p className="text-sm">{w.logs.detail}</p>
          </Card>

          <Card title="Services" level={w.db.level}>
            <ul className="space-y-1 text-sm">
              <li className="flex justify-between">
                <span>database</span>
                <span className={TXT[w.db.level]}>{w.db.detail}</span>
              </li>
              {w.organs.map((o) => (
                <li key={o.id} className="flex justify-between">
                  <span>{o.name}</span>
                  <span className={TXT[o.level]}>
                    {o.detail}
                    {o.restarts > 0 ? ` · ${o.restarts} restarts` : ""}
                  </span>
                </li>
              ))}
              <li className="flex justify-between">
                <span>secrets</span>
                <span className={TXT[w.secrets.level]}>
                  {w.secrets.backend} · {w.secrets.strength}
                </span>
              </li>
            </ul>
          </Card>
        </>
      )}

      {snap && <ExportCard />}

      {snap && snap.alerts.length > 0 && (
        <Card title="Recent alerts">
          <ul className="space-y-2 text-sm">
            {snap.alerts.map((a) => (
              <li key={a.id}>
                <span className={a.severity === "crit" ? "text-rose-300" : a.severity === "warn" ? "text-amber-300" : "text-slate-300"}>{a.title}</span>
                <span className="ml-2 text-xs text-slate-500">{ago(Date.parse(a.ts))}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </main>
  );
}
