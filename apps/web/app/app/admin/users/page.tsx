import { notFound } from "next/navigation";
import { UsersAdmin } from "@/components/admin/UsersAdmin";
import { serverClient } from "@/lib/supabase-server";

// GreenThread's own staff (public.platform_admins). Everyone else, factory admins
// included, gets "not found".
export default async function AdminUsers() {
  const supabase = await serverClient();
  const { data } = await supabase.rpc("is_platform_admin");
  if (data !== true) notFound();
  return <UsersAdmin />;
}
