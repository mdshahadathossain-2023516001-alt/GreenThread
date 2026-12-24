import { notFound } from "next/navigation";
import { BuyerOrgsAdmin } from "@/components/admin/BuyerOrgsAdmin";
import { serverClient } from "@/lib/supabase-server";

// Platform admins only; everyone else gets "not found".
export default async function AdminBuyerOrgs() {
  const supabase = await serverClient();
  const { data } = await supabase.rpc("is_platform_admin");
  if (data !== true) notFound();
  return <BuyerOrgsAdmin />;
}
