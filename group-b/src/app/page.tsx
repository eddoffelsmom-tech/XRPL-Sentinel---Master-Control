import { cookies } from "next/headers";
import { SESSION_COOKIE, configuredToken, verifySession } from "@/lib/sentinel/auth";
import Dashboard from "./dashboard";
import LoginForm from "./login-form";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const token = configuredToken();
  const authed = token ? verifySession((await cookies()).get(SESSION_COOKIE)?.value) : false;
  if (!authed) return <LoginForm closed={!token} />;
  return <Dashboard />;
}
