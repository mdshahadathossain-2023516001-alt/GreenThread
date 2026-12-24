import { fromPostgrest } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";

// POST /api/v1/factories/{id}/invites/{inviteId}/resend: start its 7 days again (factory_admin).
export const POST = route<{ id: string; inviteId: string }>({ write: true }, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const { data, error } = await supabase.rpc("resend_invite", { p_factory: fid, p_invite: id(params.inviteId, "invite") });
  if (error) throw fromPostgrest(error);
  return { data: { id: params.inviteId, expires_at: data } };
});
