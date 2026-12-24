import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isBlocked } from "./lib/account-status";

// Refreshes the Supabase session cookie on page loads, sends signed-out visitors
// to the sign-in page, and signs out suspended and banned accounts. API routes are
// not matched (they check the session themselves, and proxy would buffer large uploads).
export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return NextResponse.next();
  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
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
  if (!data.user && request.nextUrl.pathname.startsWith("/app")) {
    return goTo("/login", { next: request.nextUrl.pathname });
  }
  return response;
}

export const config = { matcher: ["/app/:path*", "/login"] };
