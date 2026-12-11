"use client";

import { useState } from "react";

export default function LoginPage() {
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin }) });
    setBusy(false);
    if (r.ok) window.location.href = "/";
    else setErr(r.status === 429 ? "Too many attempts — wait a few minutes." : "Wrong PIN.");
  }

  return (
    <main className="grid min-h-screen place-items-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl border border-white/10 bg-white/5 p-6">
        <h1 className="text-xl font-semibold text-white">XRPL Sentinel</h1>
        <p className="text-sm text-slate-400">Read-only view. Enter your access PIN / token.</p>
        <input
          type="password"
          autoFocus
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-white outline-none focus:border-sky-400"
          placeholder="PIN"
          autoComplete="current-password"
        />
        {err && <p className="text-sm text-rose-400">{err}</p>}
        <button disabled={busy || !pin} className="w-full rounded-lg bg-sky-500 py-2 font-medium text-black disabled:opacity-40">
          {busy ? "Checking…" : "Unlock"}
        </button>
      </form>
    </main>
  );
}
