import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { authorize } from "@/lib/sentinel/auth";
import Dashboard from "./dashboard";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const a = authorize(await headers());
  if (!a.ok) {
    if (a.status === 401) redirect("/login");
    return (
      <main className="grid min-h-screen place-items-center p-6">
        <p className="max-w-md rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-amber-200">{a.error}</p>
      </main>
    );
  }
  return <Dashboard authMode={a.mode} />;
}
