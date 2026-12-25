import "server-only";
import { notFound, redirect } from "next/navigation";
import { stopOnFault } from "./http";
import { serverClient } from "./supabase-server";

/** GreenThread's own staff (public.platform_admins), with two-step sign-in. Everyone else,
 *  factory admins included, gets "not found". */
export async function platformAdminPage() {
  const supabase = await serverClient();
  const [{ data: admin, error: adminFault }, { data: needsCode, error: codeFault }] = await Promise.all([supabase.rpc("is_platform_admin"), supabase.rpc("platform_admin_needs_code")]);
  stopOnFault(adminFault, codeFault);
  if (admin === true) return;
  if (needsCode === true) redirect("/app/settings?need=code");
  notFound();
}
