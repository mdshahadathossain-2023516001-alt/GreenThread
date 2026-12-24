import { fromPostgrest } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";

// DELETE /api/v1/factories/{id}/invites/{inviteId}: cancel an invite nobody has used (factory_admin).
export const DELETE = route<{ id: string; inviteId: string }>({ write: true }, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const { error } = await supabase.rpc("revoke_invite", { p_factory: fid, p_invite: id(params.inviteId, "invite") });
  if (error) throw fromPostgrest(error);
  return { data: { id: params.inviteId } };
});
