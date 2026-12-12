import { Pagination } from "@greenthread/schema";
import { afterCursorFilter, decodeCursor, fromPostgrest, page } from "@/lib/http";
import { query, route } from "@/lib/route";
import { prov, val, type Figure } from "@/lib/figure";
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

  // buyers read passports through buyer_passport(): published only, shared fields only
  const [orders, ...shared] = await Promise.all([
    supabase.from("orders").select("id, po_number, product, pieces, start_date, end_date").in("id", orderIds),
    ...orderIds.map((oid) => supabase.rpc("buyer_passport", { p_order: oid })),
  ]);
  if (orders.error) throw fromPostgrest(orders.error);
  const byOrder = new Map(orders.data.map((o) => [o.id, o]));
  type Shared = { order_id: string; version: number; public_slug: string; published_at: string; sha256: string;
                  payload: { emissions?: { kg_co2e_per_piece?: Figure; kg_co2e_total?: Figure } } };
  const pass = new Map<string, Shared>();
  for (const r of shared) {
    if (r.error) throw fromPostgrest(r.error);
    if (r.data) pass.set((r.data as Shared).order_id, r.data as Shared);
  }

  return {
    data: pg.data.map((a) => {
      const p = pass.get(a.order_id);
      const em = p?.payload.emissions ?? null;
      return {
        order: byOrder.get(a.order_id) ?? { id: a.order_id },
        shared_at: a.granted_at,
        passport: p
          ? {
              version: p.version,
              published_at: p.published_at,
              sha256: p.sha256,
              kg_co2e_per_piece: val(em?.kg_co2e_per_piece),
              kg_co2e_total: val(em?.kg_co2e_total),
              per_piece_provenance: prov(em?.kg_co2e_per_piece),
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
