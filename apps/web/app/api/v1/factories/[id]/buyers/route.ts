import { fromPostgrest } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/buyers: the organisations this factory shares passports with,
// and the verified ones it may invite people to (factory_admin, merchandiser).
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "merchandiser"]);
  const [access, orgs] = await Promise.all([
    supabase.from("buyer_access").select("buyer_org_id").eq("factory_id", fid).is("revoked_at", null),
    supabase.from("buyer_orgs").select("id, name, country, email_domain, verified_at").order("name"),
  ]);
  if (access.error) throw fromPostgrest(access.error);
  if (orgs.error) throw fromPostgrest(orgs.error);
  const orders = new Map<string, number>();
  for (const a of access.data) orders.set(a.buyer_org_id, (orders.get(a.buyer_org_id) ?? 0) + 1);
  const all = orgs.data.map(({ verified_at, ...o }) => ({ ...o, verified: !!verified_at, orders: orders.get(o.id) ?? 0 }));
  return { data: { shared: all.filter((o) => o.orders > 0), verified: all.filter((o) => o.verified) } };
});
