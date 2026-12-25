import "server-only";
import { supabaseEnv } from "./supabase";

let logged: string | null = null;
/** Says once in the server log why there is no Google button, and again if the reason changes. */
function hidden(why: string): false {
  if (logged !== why) console.warn(`"Continue with Google" is hidden: ${why}`);
  logged = why;
  return false;
}

/**
 * Whether Google sign-in is switched on in Supabase Auth (its public settings, kept
 * for a minute), so the button shows only when it works and needs no setting here.
 * If Supabase does not answer quickly, the page simply has no Google button.
 */
export async function googleEnabled(): Promise<boolean> {
  try {
    const { url, anonKey } = supabaseEnv();
    const res = await fetch(`${url}/auth/v1/settings`, {
      headers: { apikey: anonKey }, next: { revalidate: 60 }, signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return hidden(`Supabase Auth answered ${res.status} for its settings`);
    const settings = (await res.json()) as { external?: { google?: boolean } };
    if (settings.external?.google !== true) return hidden("the Google provider is off in Supabase Auth");
    logged = null;
    return true;
  } catch {
    return hidden("Supabase Auth did not answer");
  }
}
