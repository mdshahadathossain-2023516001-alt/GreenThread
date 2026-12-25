import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import type { AuthError, Session } from "@supabase/supabase-js";
import { RESET_PATH, safeNext } from "./auth-rules";
import { LOCALE_COOKIE, isLocale } from "./i18n/config";
import { tokenClaim } from "./mfa";
import { siteUrl } from "./site-url";
import { serverClient } from "./supabase-server";

/** Names the session that an emailed reset link opened: only that one may choose a new password
 *  without knowing the old one. The page and /api/v1/auth/new-password check it. */
const RECOVERY_COOKIE = "gt_recovery";
const TYPES = ["signup", "email", "recovery"] as const;

/** Redirects to a page of this site: the configured address, never the Host header. */
export function redirectTo(path: string): NextResponse {
  const res = NextResponse.redirect(new URL(path, siteUrl()), 303);
  res.headers.set("cache-control", "no-store");
  res.headers.set("referrer-policy", "no-referrer");   // the address held a one-time token
  return res;
}

/** Signed in: on to the page, with the language saved in the profile, as the sign-in form does. */
export async function signedIn(path: string): Promise<NextResponse> {
  const res = redirectTo(path);
  const { data: profile } = await (await serverClient()).from("profiles").select("preferred_language").maybeSingle();
  if (isLocale(profile?.preferred_language)) {
    res.cookies.set(LOCALE_COOKIE, profile.preferred_language, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  }
  return res;
}

/**
 * Finishes the link of a confirmation or reset email.
 *   ?token_hash=&type=   our templates (supabase/templates): works in any browser
 *   ?code=               Supabase's default templates: signs in only in the browser that asked
 */
export async function finishEmailLink(req: NextRequest): Promise<NextResponse> {
  const q = req.nextUrl.searchParams;
  const type = TYPES.find((x) => x === q.get("type"));
  const reset = type === "recovery" || q.get("next") === RESET_PATH;
  // the "#" drops the error text Supabase adds after its own "#", which the browser would keep
  const failed = reset ? "/forgot-password?error=link#" : "/login?error=link#";
  const tokenHash = q.get("token_hash"), code = q.get("code");
  const { auth } = await serverClient();
  let done: { data: { session: Session | null }; error: AuthError | null };
  if (tokenHash && type) {
    done = await auth.verifyOtp({ token_hash: tokenHash, type });
    if (done.error) return redirectTo(failed);
  } else if (code) {
    done = await auth.exchangeCodeForSession(code);
    // Supabase sends a code only after it accepted the link, so the email is confirmed even
    // when the link opened in another browser (a mail app's, for example) and cannot sign in there.
    if (done.error) return redirectTo(reset ? "/forgot-password?error=browser" : "/login?confirmed=1");
  } else {
    return redirectTo(failed);
  }
  const res = await signedIn(reset ? RESET_PATH : safeNext(q.get("next")));
  const session = tokenClaim(done.data.session?.access_token, "session_id");
  if (reset && session) {
    res.cookies.set(RECOVERY_COOKIE, session, { path: "/", maxAge: 60 * 60, httpOnly: true, sameSite: "lax", secure: siteUrl().startsWith("https:") });
  }
  return res;
}

/** The signed-in session, if an emailed reset link opened it. */
export async function recoverySession() {
  const supabase = await serverClient();
  const [{ data: u }, { data: s }] = [await supabase.auth.getUser(), await supabase.auth.getSession()];
  const opened = (await cookies()).get(RECOVERY_COOKIE)?.value;
  if (!u.user || !opened || tokenClaim(s.session?.access_token, "session_id") !== opened) return null;
  return { supabase, user: u.user, accessToken: s.session!.access_token };
}

export async function endRecovery() {
  (await cookies()).delete(RECOVERY_COOKIE);
}
