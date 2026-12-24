import "server-only";
import { notFound, redirect } from "next/navigation";
import { serverClient } from "./supabase-server";

/** GreenThread's own staff (public.platform_admins), with two-step sign-in. Everyone else,
 *  factory admins included, gets "not found". */
export async function platformAdminPage() {
  const supabase = await serverClient();
  const [{ data: admin }, { data: needsCode }] = await Promise.all([supabase.rpc("is_platform_admin"), supabase.rpc("platform_admin_needs_code")]);
  if (admin === true) return;
  if (needsCode === true) redirect("/app/settings?need=code");
  notFound();
}
