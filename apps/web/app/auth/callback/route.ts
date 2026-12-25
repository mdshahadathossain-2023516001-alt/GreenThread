import { NextResponse, type NextRequest } from "next/server";
import { RESET_PATH, googleFailurePath, safeNext } from "@/lib/auth-rules";
import { LOCALE_COOKIE, isLocale } from "@/lib/i18n/config";
import { siteUrl } from "@/lib/report";
import { serverClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

const TYPES = ["signup", "email", "recovery"] as const;
type LinkType = (typeof TYPES)[number];

// GET /auth/callback: finishes an emailed link or a Google sign-in.
//   ?token_hash=&type=   our email templates (supabase/templates); works on any device
//   ?code=               Google, and Supabase's default templates; only in the browser that asked
//   ?via=google          marks a Google sign-in, for its own error messages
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
  const google = q.get("via") === "google";
  const reset = !google && (type === "recovery" || q.get("next") === RESET_PATH);
  // the "#" drops the error text Supabase adds after its own "#", which the browser would keep
  if (google && q.get("error")) return to(`${googleFailurePath(q)}#`);
  const failed = google ? "/login?error=google" : reset ? "/forgot-password?error=link" : "/login?error=link";
  const tokenHash = q.get("token_hash");
  const code = q.get("code");

  const supabase = await serverClient();
  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    if (error) return to(failed);
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    // Supabase sends a code only after it accepted the link, so the email is confirmed even
    // when the link opened in another browser (a mail app's, for example) and cannot sign in there.
    if (error) return to(google ? failed : reset ? "/forgot-password?error=browser" : "/login?confirmed=1");
  } else {
    return to(failed);
  }
  const res = to(reset ? RESET_PATH : safeNext(q.get("next")));
  // bring back the language saved in the profile, as the sign-in form does
  const { data: profile } = await supabase.from("profiles").select("preferred_language").maybeSingle();
  if (isLocale(profile?.preferred_language)) {
    res.cookies.set(LOCALE_COOKIE, profile.preferred_language, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  }
  return res;
}
