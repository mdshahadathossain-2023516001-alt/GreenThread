import { fromPostgrest } from "@/lib/http";
import { id, requireBuyerAdmin, route } from "@/lib/route";

// GET /api/v1/buyer-orgs/{id}/invites: the organisation's own waiting invites (buyer_admin).
export const GET = route<{ id: string }>({}, async ({ supabase, user, params }) => {
  const org = id(params.id, "buyer organisation");
  await requireBuyerAdmin(supabase, org, user.id);
  const { data, error } = await supabase.from("buyer_invites").select("id, email, created_at, expires_at")
    .eq("buyer_org_id", org).is("factory_id", null).is("accepted_at", null).is("revoked_at", null).order("created_at", { ascending: false });
  if (error) throw fromPostgrest(error);
  return { data };
});
