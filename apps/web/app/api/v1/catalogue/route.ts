import { Pagination } from "@greenthread/schema";
import { sourceShares, weakest } from "@/lib/figure";
import { afterCursorFilter, decodeCursor, fromPostgrest, page } from "@/lib/http";
import { query, route } from "@/lib/route";
import { checkPassport, getPublicPassport } from "@/lib/public-passport";
import { siteUrl } from "@/lib/report";

// GET /api/v1/catalogue: products that factories listed, for any signed-in buyer.
// Only a published passport's figures; no PO number, quantity, buyer or cost.
export const GET = route({}, async ({ supabase, req }) => {
  const q = query(req, Pagination);
  let sel = supabase.rpc("product_catalogue").select("*");
  const c = decodeCursor(q.cursor);
  if (c) sel = sel.or(afterCursorFilter("listed_at", "desc", c));
  const { data, error } = await sel.order("listed_at", { ascending: false }).order("id", { ascending: false }).limit(q.limit + 1);
  if (error) throw fromPostgrest(error);
  const pg = page(data.map((r) => ({ ...r, id: r.id!, listed_at: r.listed_at! })), q.limit, "listed_at");
  // "Verified" is checked here, never assumed: the same hash and signature check as the passport page
  const verified = await Promise.all(pg.data.map(async (r) => {
    const p = await getPublicPassport(r.public_slug!).catch(() => null);
    return !!p && (await checkPassport(p)).verified;
  }));
  return {
    data: pg.data.map((r, i) => ({
      id: r.id,
      product: r.product,
      factory: r.factory,
      city: r.city,
      country: r.country,
      kg_co2e_per_piece: r.kg_co2e_per_piece,
      source: r.source_type ?? weakest(sourceShares(r.data_quality as Parameters<typeof sourceShares>[0])),
      verified: verified[i],
      published_at: r.published_at,
      verify_url: `${siteUrl()}/p/${r.public_slug}`,
      report_pdf: `/api/v1/catalogue/${r.public_slug}/report.pdf`,
    })),
    next_cursor: pg.next_cursor,
  };
});
