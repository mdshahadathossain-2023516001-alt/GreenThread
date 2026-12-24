import { fromPostgrest } from "@/lib/http";
import { id, route } from "@/lib/route";

// POST /api/v1/buyer-invites/{id}/resend: start its 7 days again.
export const POST = route<{ inviteId: string }>({ write: true }, async ({ supabase, params }) => {
  const invite = id(params.inviteId, "invite");
  const { data, error } = await supabase.rpc("resend_buyer_invite", { p_invite: invite });
  if (error) throw fromPostgrest(error);
  return { data: { id: invite, expires_at: data } };
});
