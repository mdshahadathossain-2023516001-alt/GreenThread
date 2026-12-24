import "server-only";
import { supabaseEnv } from "./supabase";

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
    if (!res.ok) return false;
    const settings = (await res.json()) as { external?: { google?: boolean } };
    return settings.external?.google === true;
  } catch {
    return false;
  }
}
