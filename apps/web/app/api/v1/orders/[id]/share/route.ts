import { Share } from "@greenthread/schema";
import { ApiError, fromPostgrest, json } from "@/lib/http";
import { body, loadOrder, requireRole, route } from "@/lib/route";

// POST /api/v1/orders/{id}/share {buyer_org_id, action: grant|revoke, share_fields?}
// factory_admin grants or revokes a buyer org's access to the order's
// published passports and reports. Revoking takes effect immediately (RLS).
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params, user }) => {
  const order = await loadOrder(supabase, params.id);
  await requireRole(supabase, order.factory_id, ["factory_admin"]);
  const b = await body(req, Share);

  if (b.action === "revoke") {
    const { data, error } = await supabase
      .from("buyer_access")
      .update({ revoked_at: new Date().toISOString(), revoked_by: user.id })
      .eq("order_id", order.id)
      .eq("buyer_org_id", b.buyer_org_id)
      .is("revoked_at", null)
      .select();
    if (error) throw fromPostgrest(error);
    if (!data.length) throw new ApiError(404, "not_found", "this buyer org has no active access to the order");
    return { data: data[0] };
  }

  const existing = await supabase
    .from("buyer_access")
    .select("*")
    .eq("order_id", order.id)
    .eq("buyer_org_id", b.buyer_org_id)
    .is("revoked_at", null)
    .maybeSingle();
  if (existing.error) throw fromPostgrest(existing.error);
  if (existing.data) {
    if (!b.share_fields) return { data: existing.data, already_shared: true };
    const upd = await supabase.from("buyer_access").update({ share_fields: b.share_fields }).eq("id", existing.data.id).select().single();
    if (upd.error) throw fromPostgrest(upd.error);
    return { data: upd.data, already_shared: true };
  }

  const { data, error } = await supabase
    .from("buyer_access")
    .insert({ order_id: order.id, factory_id: order.factory_id, buyer_org_id: b.buyer_org_id, granted_by: user.id,
              ...(b.share_fields ? { share_fields: b.share_fields } : {}) })
    .select()
    .single();
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});
