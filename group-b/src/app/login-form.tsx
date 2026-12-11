"use client";

import { useState } from "react";

export default function LoginForm({ closed }: { closed: boolean }) {
  const [pin, setPin] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const res = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin }) });
    setBusy(false);
    if (res.ok) window.location.reload();
    else setErr(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "login failed");
  }

  return (
    <main className="grid min-h-screen place-items-center bg-slate-950 px-5">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-6">
        <div>
          <p className="text-xs uppercase tracking-widest text-emerald-400">XRPL Sentinel</p>
          <h1 className="mt-1 text-xl font-semibold text-slate-100">Read-only console</h1>
        </div>
        {closed ? (
          <p className="rounded-lg bg-amber-950/60 p-3 text-sm text-amber-200">
            Web view is closed: set <code>SENTINEL_TOKEN</code> (8+ chars) in the server environment.
          </p>
        ) : (
          <>
            <input
              type="password"
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="PIN / token"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-slate-100 outline-none focus:border-emerald-500"
            />
            {err && <p className="text-sm text-rose-400">{err}</p>}
            <button disabled={busy || !pin} className="w-full rounded-lg bg-emerald-500 py-3 font-medium text-slate-950 disabled:opacity-40">
              {busy ? "Checking…" : "Unlock"}
            </button>
          </>
        )}
      </form>
    </main>
  );
}
