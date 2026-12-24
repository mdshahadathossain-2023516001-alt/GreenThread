import { InviteMember } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, id, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/members: names, emails and roles, for any member.
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, null);
  const { data, error } = await supabase.rpc("list_members", { p_factory: fid });
  if (error) throw fromPostgrest(error);
  return { data };
});

// POST /api/v1/factories/{id}/members: factory_admin invites a member with a role.
// The person accepts it in the app; the answer is the same whether or not they have an account.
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
