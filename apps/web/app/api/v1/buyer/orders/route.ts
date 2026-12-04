import { Pagination } from "@greenthread/schema";
import { afterCursorFilter, decodeCursor, fromPostgrest, page } from "@/lib/http";
import { query, route } from "@/lib/route";
import { siteUrl } from "@/lib/report";

// GET /api/v1/buyer/orders: orders shared with the caller's buyer org, with the
// current published passport summary. RLS limits rows to active grants.
export const GET = route({}, async ({ supabase, req, user }) => {
  const q = query(req, Pagination);
  const orgs = await supabase.from("buyer_org_members").select("buyer_org_id").eq("user_id", user.id);
  if (orgs.error) throw fromPostgrest(orgs.error);
  const orgIds = orgs.data.map((o) => o.buyer_org_id);
  if (!orgIds.length) return { data: [], next_cursor: null };

  let sel = supabase.from("buyer_access").select("id, order_id, buyer_org_id, granted_at").in("buyer_org_id", orgIds).is("revoked_at", null);
  const c = decodeCursor(q.cursor);
  if (c) sel = sel.or(afterCursorFilter("granted_at", "desc", c));
  const access = await sel.order("granted_at", { ascending: false }).order("id", { ascending: false }).limit(q.limit + 1);
  if (access.error) throw fromPostgrest(access.error);
  const pg = page(access.data.map((a) => ({ ...a, granted_at: a.granted_at ?? "" })), q.limit, "granted_at");
  const orderIds = pg.data.map((a) => a.order_id);
  if (!orderIds.length) return pg;

  const [orders, passports] = await Promise.all([
    supabase.from("orders").select("id, po_number, product, pieces, start_date, end_date").in("id", orderIds),
    supabase
      .from("passports")
      .select("order_id, version, public_slug, published_at, sha256, payload->emissions")
      .in("order_id", orderIds)
      .eq("status", "published"),
  ]);
  if (orders.error) throw fromPostgrest(orders.error);
  if (passports.error) throw fromPostgrest(passports.error);
  const byOrder = new Map(orders.data.map((o) => [o.id, o]));
  const pass = new Map(passports.data.map((p) => [p.order_id, p]));

  return {
    data: pg.data.map((a) => {
      const p = pass.get(a.order_id);
      const em = (p?.emissions ?? null) as { kg_co2e_per_piece?: number; kg_co2e_total?: number } | null;
      return {
        order: byOrder.get(a.order_id) ?? { id: a.order_id },
        shared_at: a.granted_at,
        passport: p
          ? {
              version: p.version,
              published_at: p.published_at,
              sha256: p.sha256,
              kg_co2e_per_piece: em?.kg_co2e_per_piece ?? null,
              kg_co2e_total: em?.kg_co2e_total ?? null,
              verify_url: `${siteUrl()}/p/${p.public_slug}`,
              report_pdf: `/api/v1/orders/${a.order_id}/report.pdf`,
              report_json: `/api/v1/orders/${a.order_id}/report.json`,
            }
          : null,
      };
    }),
    next_cursor: pg.next_cursor,
  };
});
