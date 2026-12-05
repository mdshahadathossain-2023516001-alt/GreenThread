import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Database } from "@greenthread/schema";
import { supabaseEnv } from "./supabase";

/** Server components: the signed-in user's client (RLS applies). */
export async function serverClient() {
  const { url, anonKey } = supabaseEnv();
  const store = await cookies();
  return createServerClient<Database>(url, anonKey, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          list.forEach(({ name, value, options }) => store.set(name, value, options));
        } catch {
          /* server components cannot set cookies; proxy.ts refreshes the session */
        }
      },
    },
  });
}
