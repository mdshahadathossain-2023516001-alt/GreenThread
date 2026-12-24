import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@greenthread/schema";
import { authMessage, type AuthMessage } from "./auth-rules";

/** Sign in with a password, keeping to the limit on wrong ones (login_allowed and
 *  login_failed, 20261224000006_sign_in_security.sql). Returns the message to show, or null.
 *  If the limit cannot be asked, signing in goes on. */
export async function passwordSignIn(client: SupabaseClient<Database>, email: string, password: string): Promise<AuthMessage | null> {
  const allowed = await client.rpc("login_allowed", { p_email: email });
  if (allowed.data === false) return "rate_limited";
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (!error) return null;
  if (error.code === "invalid_credentials") {
    const more = await client.rpc("login_failed", { p_email: email });
    if (more.data === false) return "rate_limited";
  }
  return authMessage(error);
}
