import { UpdateMember } from "@greenthread/schema";
import { fromPostgrest } from "@/lib/http";
import { body, id, requireRole, route } from "@/lib/route";

type Params = { id: string; userId: string };

// PATCH /api/v1/factories/{id}/members/{userId}: change a member's role (factory_admin).
// The database refuses admin roles, admins' own rows and the caller's own role.
export const PATCH = route<Params>({ write: true }, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const b = await body(req, UpdateMember);
  const { data, error } = await supabase.rpc("change_member_role", {
    p_factory: fid, p_user: id(params.userId, "member"), p_role: b.role, p_extra_roles: b.extra_roles, p_valid_until: b.valid_until ?? null,
  });
  if (error) throw fromPostgrest(error);
  return { data };
});

// DELETE /api/v1/factories/{id}/members/{userId}: take a member's access away (factory_admin).
export const DELETE = route<Params>({ write: true }, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const { error } = await supabase.rpc("remove_member", { p_factory: fid, p_user: id(params.userId, "member") });
  if (error) throw fromPostgrest(error);
  return { data: { user_id: params.userId } };
});
