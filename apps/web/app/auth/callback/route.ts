import type { NextRequest } from "next/server";
import { finishEmailLink, redirectTo, signedIn } from "@/lib/auth-finish";
import { GOOGLE_NEXT_COOKIE, googleFailurePath, safeNext } from "@/lib/auth-rules";
import { serverClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

// GET /auth/callback: finishes a Google sign-in. GoogleButton leaves a cookie with the page to
// open afterwards; without it this is an emailed link from before /auth/confirm existed.
// A new Google account gets its profile from the same database trigger as any other, so it is
// a buyer without a role, and invites wait in /app for the person to accept them.
export async function GET(req: NextRequest) {
  const next = req.cookies.get(GOOGLE_NEXT_COOKIE)?.value;
  if (next === undefined) return finishEmailLink(req);
  const q = req.nextUrl.searchParams;
  const code = q.get("code");
  const failed = !code || !!(await (await serverClient()).auth.exchangeCodeForSession(code)).error;
  // the "#" drops the error text Supabase adds after its own "#", which the browser would keep
  const res = failed ? redirectTo(`${googleFailurePath(q)}#`) : await signedIn(safeNext(next));
  res.cookies.set(GOOGLE_NEXT_COOKIE, "", { path: "/auth/callback", maxAge: 0 });
  return res;
}
