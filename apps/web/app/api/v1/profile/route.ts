import { UpdateProfile } from "@greenthread/schema";
import { cookies } from "next/headers";
import { fromPostgrest, json } from "@/lib/http";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale } from "@/lib/i18n/config";
import { body, route } from "@/lib/route";

const COOKIE = { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" as const };

function withLanguageCookie(res: Response, lang: string): Response {
  const r = new Response(res.body, res);
  r.headers.append("set-cookie", `${LOCALE_COOKIE}=${lang}; Path=${COOKIE.path}; Max-Age=${COOKIE.maxAge}; SameSite=Lax`);
  return r;
}

// GET /api/v1/profile: the caller's interface language. Also sets the gt_lang
// cookie, so the saved choice follows the user to a new device after sign-in.
export const GET = route({}, async ({ supabase, user }) => {
  const { data, error } = await supabase.from("profiles").select("preferred_language").eq("user_id", user.id).maybeSingle();
  if (error) throw fromPostgrest(error);
  // nothing saved yet: keep the language chosen on this device
  const cookie = (await cookies()).get(LOCALE_COOKIE)?.value;
  const lang = data?.preferred_language ?? (isLocale(cookie) ? cookie : DEFAULT_LOCALE);
  return withLanguageCookie(json({ data: { preferred_language: lang, email: user.email } }), lang);
});

// PUT /api/v1/profile {preferred_language: en|bn}: saved in profiles and the cookie.
export const PUT = route({ write: true, whileRestricted: true }, async ({ supabase, req, user }) => {
  const b = await body(req, UpdateProfile);
  const { data, error } = await supabase
    .from("profiles")
    .upsert({ user_id: user.id, preferred_language: b.preferred_language }, { onConflict: "user_id" })
    .select("preferred_language")
    .single();
  if (error) throw fromPostgrest(error);
  return withLanguageCookie(json({ data }), data.preferred_language);
});
