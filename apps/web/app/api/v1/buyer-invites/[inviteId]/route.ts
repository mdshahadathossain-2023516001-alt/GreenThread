import { fromPostgrest } from "@/lib/http";
import { id, route } from "@/lib/route";

// DELETE /api/v1/buyer-invites/{id}: cancel a waiting buyer invite. The database answers
// "not found" to anyone but the inviting factory or organisation.
export const DELETE = route<{ inviteId: string }>({ write: true }, async ({ supabase, params }) => {
  const invite = id(params.inviteId, "invite");
  const { error } = await supabase.rpc("revoke_buyer_invite", { p_invite: invite });
  if (error) throw fromPostgrest(error);
  return { data: { id: invite } };
});
