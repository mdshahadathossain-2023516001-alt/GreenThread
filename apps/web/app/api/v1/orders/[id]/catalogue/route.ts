import { ListProduct } from "@greenthread/schema";
import { ApiError, fromPostgrest } from "@/lib/http";
import { body, loadOrder, requireRole, route } from "@/lib/route";

// GET /api/v1/orders/{id}/catalogue: is this product in the buyers' catalogue?
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const order = await loadOrder(supabase, params.id);
  await requireRole(supabase, order.factory_id, ["factory_admin", "merchandiser", "auditor"]);
  const { data, error } = await supabase.from("catalogue_listings").select("listed_at").eq("order_id", order.id).maybeSingle();
  if (error) throw fromPostgrest(error);
  return { data: { listed: !!data, listed_at: data?.listed_at ?? null } };
});

// PUT /api/v1/orders/{id}/catalogue {listed}: the factory admin puts the product in or takes it out.
export const PUT = route<{ id: string }>({ write: true }, async ({ supabase, req, params, user }) => {
  const order = await loadOrder(supabase, params.id);
  await requireRole(supabase, order.factory_id, ["factory_admin"]);
  const { listed } = await body(req, ListProduct);
  if (!listed) {
    const { error } = await supabase.from("catalogue_listings").delete().eq("order_id", order.id);
    if (error) throw fromPostgrest(error);
    return { data: { listed: false } };
  }
  const published = await supabase.from("passports").select("id").eq("order_id", order.id).eq("status", "published").limit(1);
  if (published.error) throw fromPostgrest(published.error);
  if (!published.data.length) throw new ApiError(409, "no_passport", "publish the order's passport before listing the product");
  const { error } = await supabase.from("catalogue_listings").insert({ order_id: order.id, factory_id: order.factory_id, listed_by: user.id });
  if (error && error.code !== "23505") throw fromPostgrest(error);   // already listed: nothing to do
  return { data: { listed: true } };
});
