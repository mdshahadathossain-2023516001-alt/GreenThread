import { reportPassport } from "@/lib/passports";
import { reportPdf } from "@/lib/report";
import { loadOrder, route } from "@/lib/route";

// GET /api/v1/orders/{id}/report.pdf: buyer report with the QR verification code.
// Factory roles and buyers with access (RLS on orders and passports decides).
// Published passports never change, so their PDF is cached in the reports bucket.
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const order = await loadOrder(supabase, params.id);
  const p = await reportPassport(supabase, order.id);

  const cacheable = p.status !== "draft" && p.sha256;
  const path = `${order.factory_id}/${order.id}/v${p.version}-${p.sha256?.slice(0, 16)}.pdf`;
  let bytes: Uint8Array | null = null;
  if (cacheable) {
    const hit = await supabase.storage.from("reports").download(path);
    if (!hit.error && hit.data) bytes = new Uint8Array(await hit.data.arrayBuffer());
  }
  if (!bytes) {
    bytes = await reportPdf(p);
    if (cacheable) {
      // best effort: buyers cannot write to the bucket, factory roles can
      await supabase.storage.from("reports").upload(path, bytes, { contentType: "application/pdf", upsert: false }).catch(() => null);
    }
  }
  const name = `greenthread-${order.po_number.replace(/[^A-Za-z0-9._-]/g, "_")}-v${p.version}${p.status === "draft" ? "-DRAFT" : ""}.pdf`;
  return new Response(Buffer.from(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "private, no-store",
    },
  });
});
