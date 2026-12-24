import { fromPostgrest } from "@/lib/http";
import { id, requireBuyerAdmin, route } from "@/lib/route";

// DELETE /api/v1/buyer-orgs/{id}/members/{userId}: remove a buyer (buyer_admin; not other admins).
export const DELETE = route<{ id: string; userId: string }>({ write: true }, async ({ supabase, user, params }) => {
  const org = id(params.id, "buyer organisation");
  await requireBuyerAdmin(supabase, org, user.id);
  const { error } = await supabase.rpc("remove_buyer", { p_buyer_org: org, p_user: id(params.userId, "member") });
  if (error) throw fromPostgrest(error);
  return { data: { user_id: params.userId } };
});
