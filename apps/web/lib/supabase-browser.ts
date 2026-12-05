"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { Database } from "@greenthread/schema";

// Browser client: the public anon key only. It signs the user in and stores the
// session in cookies, which the /api/v1 routes read.
export function browserClient() {
  return createBrowserClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
}
