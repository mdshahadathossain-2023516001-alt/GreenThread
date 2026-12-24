import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isBlocked } from "./lib/account-status";
import { contentSecurityPolicy } from "./lib/csp";
import { needsCode } from "./lib/mfa";

// Every page gets a Content-Security-Policy with its own nonce. On the pages that need a
// session it also refreshes the Supabase cookie, sends signed-out visitors to the sign-in
// page, asks for the code of two-step sign-in, and signs out suspended and banned accounts.
// API routes are not matched (they check the session themselves, and proxy would buffer
// large uploads).
const SESSION_PAGES = /^\/(app|login|two-step)(\/|$)/;

export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return NextResponse.next();
  const csp = contentSecurityPolicy({ nonce: btoa(crypto.randomUUID()), supabaseUrl: url, dev: process.env.NODE_ENV === "development" });
  // Next.js reads the nonce from the request and puts it on its own scripts
  const next = () => {
    const headers = new Headers(request.headers);
    headers.set("content-security-policy", csp);
    const res = NextResponse.next({ request: { headers } });
    res.headers.set("content-security-policy", csp);
    return res;
  };
  let response = next();
  const path = request.nextUrl.pathname;
  if (!SESSION_PAGES.test(path)) return response;

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = next();
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  const { data: s } = await supabase.auth.getSession();
  // The status is asked with the token itself: a blocked person's session is already
  // deleted, so getUser() alone would only say "signed out", not why. If the question
  // fails the page still loads; the database refuses blocked accounts either way.
  const [{ data }, status] = await Promise.all([
    supabase.auth.getUser(),
    s.session
      ? supabase.rpc("my_account_status").setHeader("Authorization", `Bearer ${s.session.access_token}`).then((r) => r.data as unknown, () => null)
      : null,
  ]);
  const goTo = (path: string, search: Record<string, string>) => {
    const to = request.nextUrl.clone();
    to.pathname = path;
    to.search = new URLSearchParams(search).toString();
    const res = NextResponse.redirect(to);
    response.cookies.getAll().forEach((c) => res.cookies.set(c));   // keep refreshed or cleared session cookies
    return res;
  };
  if (isBlocked(status)) {
    await supabase.auth.signOut({ scope: "local" }).catch(() => null);
    return goTo("/account-blocked", { status });
  }
  if (path.startsWith("/login")) return response;
  if (!data.user) return goTo("/login", path.startsWith("/app") ? { next: path } : {});
  if (path.startsWith("/app") && needsCode(data.user, s.session?.access_token)) return goTo("/two-step", { next: path });
  return response;
}

// Pages only: not the API, Next.js's own files, or files with an extension.
export const config = { matcher: ["/((?!api/|_next/|well-known/|\\.well-known/|.*\\.[a-z0-9]+$).*)"] };
