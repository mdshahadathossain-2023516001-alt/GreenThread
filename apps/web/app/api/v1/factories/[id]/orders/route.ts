import { CreateOrder, Pagination } from "@greenthread/schema";
import { afterCursorFilter, decodeCursor, fromPostgrest, json, page } from "@/lib/http";
import { body, id, query, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/orders
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "merchandiser", "auditor", "compliance_officer"]);
  const q = query(req, Pagination);
  let sel = supabase.from("orders").select("*").eq("factory_id", fid);
  const c = decodeCursor(q.cursor);
  if (c) sel = sel.or(afterCursorFilter("created_at", "desc", c));
  const { data, error } = await sel.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(q.limit + 1);
  if (error) throw fromPostgrest(error);
  return page(data, q.limit, "created_at");
});

// POST /api/v1/factories/{id}/orders: merchandiser creates an order.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params, user }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "merchandiser"]);
  const b = await body(req, CreateOrder);
  const { data, error } = await supabase
    .from("orders")
    .insert({ ...b, buyer_org_id: b.buyer_org_id ?? null, factory_id: fid, created_by: user.id })
    .select()
    .single();
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});
