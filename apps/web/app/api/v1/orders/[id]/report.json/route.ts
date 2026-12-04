import { json } from "@/lib/http";
import { reportPassport } from "@/lib/passports";
import { dppJson } from "@/lib/report";
import { loadOrder, route } from "@/lib/route";

// GET /api/v1/orders/{id}/report.json: DPP-ready export with the signed payload.
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const order = await loadOrder(supabase, params.id);
  const p = await reportPassport(supabase, order.id);
  return json(dppJson(p), {
    headers: { "content-disposition": `inline; filename="greenthread-${order.po_number.replace(/[^A-Za-z0-9._-]/g, "_")}-v${p.version}.json"` },
  });
});
