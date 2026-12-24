import { ApiError, fromPostgrest } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";

// DELETE /api/v1/factories/{id}/invites/{inviteId}: cancel an invite nobody has used (factory_admin).
export const DELETE = route<{ id: string; inviteId: string }>({ write: true }, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const { data, error } = await supabase.from("factory_invites").delete()
    .eq("id", id(params.inviteId, "invite")).eq("factory_id", fid).is("accepted_at", null).select("id");
  if (error) throw fromPostgrest(error);
  if (!data.length) throw new ApiError(404, "not_found", "invite not found");
  return { data: data[0] };
});
