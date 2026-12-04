import { InviteMember } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, id, requireRole, route } from "@/lib/route";

// POST /api/v1/factories/{id}/members: factory_admin invites a member with a role.
// Existing users are added at once; others get an invite claimed at sign-up.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const b = await body(req, InviteMember);
  const { data, error } = await supabase.rpc("invite_member", {
    p_factory: fid,
    p_email: b.email,
    p_role: b.role,
    p_valid_until: b.valid_until ?? null,
  });
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});
