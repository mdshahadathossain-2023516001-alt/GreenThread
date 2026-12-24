import { NextResponse, type NextRequest } from "next/server";
import { RESET_PATH, safeNext } from "@/lib/auth-rules";
import { siteUrl } from "@/lib/report";
import { serverClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

const TYPES = ["signup", "email", "recovery"] as const;
type LinkType = (typeof TYPES)[number];

// GET /auth/callback: finishes an emailed link and signs the person in.
//   ?token_hash=&type=   our email templates (supabase/templates); works on any device
//   ?code=               Supabase's default templates; only in the browser that asked
// The redirect uses the configured site address, never the Host header, and goes
// only to /app... or /reset-password.
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const to = (path: string) => {
    const res = NextResponse.redirect(new URL(path, siteUrl()), 303);
    res.headers.set("cache-control", "no-store");
    res.headers.set("referrer-policy", "no-referrer");   // the address holds a one-time token
    return res;
  };

  const type = TYPES.find((x) => x === q.get("type")) as LinkType | undefined;
  const reset = type === "recovery" || q.get("next") === RESET_PATH;
  const failed = reset ? "/forgot-password?error=link" : "/login?error=link";
  const tokenHash = q.get("token_hash");
  const code = q.get("code");

  const supabase = await serverClient();
  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    if (error) return to(failed);
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return to(failed);
  } else {
    return to(failed);
  }
  return to(reset ? RESET_PATH : safeNext(q.get("next")));
}
