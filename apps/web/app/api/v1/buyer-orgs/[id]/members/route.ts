import { InviteBuyer } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, id, requireBuyerAdmin, route } from "@/lib/route";

// GET /api/v1/buyer-orgs/{id}/members: the organisation's buyers (buyer_admin).
export const GET = route<{ id: string }>({}, async ({ supabase, user, params }) => {
  const org = id(params.id, "buyer organisation");
  await requireBuyerAdmin(supabase, org, user.id);
  const { data, error } = await supabase.rpc("list_buyer_members", { p_buyer_org: org });
  if (error) throw fromPostgrest(error);
  return { data };
});

// POST {email}: invite a buyer with an email at the organisation's domain (buyer_admin).
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, user, params }) => {
  const org = id(params.id, "buyer organisation");
  await requireBuyerAdmin(supabase, org, user.id);
  const b = await body(req, InviteBuyer);
  const { data, error } = await supabase.rpc("invite_buyer", { p_buyer_org: org, p_email: b.email });
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});
