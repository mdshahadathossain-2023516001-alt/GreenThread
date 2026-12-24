import { FactoryInviteBuyer } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, id, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/buyer-invites: this factory's waiting buyer invites.
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "merchandiser"]);
  const { data, error } = await supabase.from("buyer_invites").select("id, buyer_org_id, email, created_at, expires_at")
    .eq("factory_id", fid).is("accepted_at", null).is("revoked_at", null).order("created_at", { ascending: false });
  if (error) throw fromPostgrest(error);
  const orgs = await supabase.from("buyer_orgs").select("id, name").in("id", data.map((i) => i.buyer_org_id));
  if (orgs.error) throw fromPostgrest(orgs.error);
  return { data: data.map((i) => ({ ...i, org_name: orgs.data.find((o) => o.id === i.buyer_org_id)?.name ?? "" })) };
});

// POST {buyer_org_id, email}: invite a buyer to a verified organisation. The answer never
// says whether the email has an account.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "merchandiser"]);
  const b = await body(req, FactoryInviteBuyer);
  const { data, error } = await supabase.rpc("invite_buyer", { p_buyer_org: b.buyer_org_id, p_email: b.email, p_factory: fid });
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});
