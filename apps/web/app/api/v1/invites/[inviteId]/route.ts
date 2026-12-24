import { AnswerInvite } from "@greenthread/schema";
import { fromPostgrest } from "@/lib/http";
import { body, id, route } from "@/lib/route";

// POST /api/v1/invites/{id} {accept}: accept or decline one's own invite.
export const POST = route<{ inviteId: string }>({ write: true }, async ({ supabase, req, params }) => {
  const invite = id(params.inviteId, "invite");
  const b = await body(req, AnswerInvite);
  const { data, error } = await supabase.rpc("answer_invite", { p_invite: invite, p_accept: b.accept });
  if (error) throw fromPostgrest(error);
  return { data };
});
