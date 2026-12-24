import { ApiError, fromPostgrest } from "@/lib/http";
import { SLUG, getPublicPassport } from "@/lib/public-passport";
import { reportPdf } from "@/lib/report";
import { route } from "@/lib/route";

// GET /api/v1/catalogue/{slug}/report.pdf: the report of a listed product, for any signed-in
// buyer. Built from the same public passport as /p/{slug}; 404 once the factory takes it off.
export const GET = route<{ slug: string }>({}, async ({ supabase, params }) => {
  if (!SLUG.test(params.slug)) throw new ApiError(404, "not_found", "product not found");
  const { data, error } = await supabase.rpc("product_catalogue").select("public_slug").eq("public_slug", params.slug).maybeSingle();
  if (error) throw fromPostgrest(error);
  const p = data && (await getPublicPassport(params.slug));
  if (!p) throw new ApiError(404, "not_found", "product not found");
  return new Response(Buffer.from(await reportPdf(p)), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="greenthread-passport-${p.public_slug}.pdf"`,
      "cache-control": "private, no-store",
    },
  });
});
