import { notFound } from "next/navigation";
import { Id } from "@greenthread/schema";
import { BuyerOrg } from "@/components/app/BuyerOrg";
import { serverClient } from "@/lib/supabase-server";

// A buyer organisation's own admin manages its buyers here; everyone else gets "not found".
export default async function OrganisationPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  if (!Id.safeParse(org).success) notFound();
  const supabase = await serverClient();
  const { data: admin } = await supabase.rpc("is_buyer_admin", { p_buyer_org: org });
  if (admin !== true) notFound();
  const { data } = await supabase.from("buyer_orgs").select("id, name, country, email_domain, verified_at").eq("id", org).maybeSingle();
  if (!data) notFound();
  return <BuyerOrg org={data} />;
}
