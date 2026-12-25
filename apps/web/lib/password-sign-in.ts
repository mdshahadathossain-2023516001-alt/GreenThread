import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@greenthread/schema";
import { authMessage, refusal, type AuthMessage } from "./auth-rules";

/** Sign in with a password, keeping to the limit on wrong ones (login_allowed and
 *  login_refused, 20261225000002_sign_in_reasons.sql). Returns the message to show, or null.
 *  If the limit cannot be asked, signing in goes on; if the reason cannot, the message is the general one. */
export async function passwordSignIn(client: SupabaseClient<Database>, email: string, password: string): Promise<AuthMessage | null> {
  const allowed = await client.rpc("login_allowed", { p_email: email });
  if (allowed.data === false) return "rate_limited";
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (!error) return null;
  if (error.code === "invalid_credentials") {
    const why = refusal((await client.rpc("login_refused", { p_email: email })).data);
    if (why) return why;
  }
  return authMessage(error);
}
