// Supabase clients for route handlers and server components.
//
// Only the public anon key lives here. Every query runs as the signed-in user
// (their JWT), so row-level security decides what they can read and write.
// The service-role key is used only by the FastAPI core service and Edge
// Functions, never by this app.
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import type { Database } from "@greenthread/schema";
import { ApiError } from "./http";

export type DB = SupabaseClient<Database>;

export function supabaseEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new ApiError(500, "misconfigured", "NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set");
  }
  return { url, anonKey };
}

/** Anonymous client: public passport page and the signing-key endpoint. */
export function anonClient(): DB {
  const { url, anonKey } = supabaseEnv();
  return createClient<Database>(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

export type UserContext = { supabase: DB; user: User; accessToken: string };

/**
 * Authenticate a request. API clients send `Authorization: Bearer <access token>`;
 * the browser app sends its Supabase session cookies. The token is verified by
 * Supabase Auth (getUser), not just decoded.
 */
export async function userFromRequest(req: Request): Promise<UserContext> {
  const { url, anonKey } = supabaseEnv();
  const header = req.headers.get("authorization");
  if (header?.toLowerCase().startsWith("bearer ")) {
    const token = header.slice(7).trim();
    const supabase = createClient<Database>(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) throw new ApiError(401, "unauthorized", "invalid or expired access token");
    return { supabase, user: data.user, accessToken: token };
  }

  const { cookies } = await import("next/headers");
  const store = await cookies();
  const supabase = createServerClient<Database>(url, anonKey, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          list.forEach(({ name, value, options }) => store.set(name, value, options));
        } catch {
          /* called from a context that cannot set cookies */
        }
      },
    },
  });
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new ApiError(401, "unauthorized", "sign in required");
  const { data: s } = await supabase.auth.getSession();
  if (!s.session) throw new ApiError(401, "unauthorized", "sign in required");
  return { supabase, user: data.user, accessToken: s.session.access_token };
}
