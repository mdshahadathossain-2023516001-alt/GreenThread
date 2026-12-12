import { Pagination } from "@greenthread/schema";
import { callCore } from "@/lib/core";
import { afterCursorFilter, ApiError, decodeCursor, fromPostgrest, json, page } from "@/lib/http";
import { id, query, requireRole, route } from "@/lib/route";

const TYPES: Record<string, string> = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const MAX_BYTES = 20 * 1024 * 1024;

// GET /api/v1/factories/{id}/bills
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager", "auditor"]);
  const q = query(req, Pagination);
  let sel = supabase.from("bills").select("*").eq("factory_id", fid);
  const c = decodeCursor(q.cursor);
  if (c) sel = sel.or(afterCursorFilter("created_at", "desc", c));
  const { data, error } = await sel.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(q.limit + 1);
  if (error) throw fromPostgrest(error);
  return page(data, q.limit, "created_at");
});

// POST /api/v1/factories/{id}/bills (multipart: file, optional defer=true). Stores the bill under the
// user's session (Storage RLS), then the core service extracts the fields.
// Returns the extracted fields; bills below the confidence threshold wait for review.
// defer=true queues the bill for the monthly batch (half the AI cost, results within a day of the run).
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params, user }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager"]);

  const form = await req.formData().catch(() => {
    throw new ApiError(400, "invalid_form", "send multipart/form-data with a file");
  });
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new ApiError(422, "validation_failed", "file: a bill file is required");
  if (file.size > MAX_BYTES) throw new ApiError(413, "too_large", "bills are limited to 20 MB");
  const ext = TYPES[file.type];
  if (!ext) throw new ApiError(415, "unsupported_type", "upload a PDF, PNG, JPEG or WebP");

  const { data: bill, error } = await supabase
    .from("bills")
    .insert({ factory_id: fid, uploaded_by: user.id, status: "pending_review" })
    .select("id")
    .single();
  if (error) throw fromPostgrest(error);

  const path = `${fid}/${bill.id}.${ext}`;
  const up = await supabase.storage.from("bills").upload(path, file, { contentType: file.type, upsert: false });
  if (up.error) {
    await supabase.from("bills").update({ status: "rejected" }).eq("id", bill.id);
    throw new ApiError(502, "storage_failed", "could not store the bill file");
  }
  const upd = await supabase.from("bills").update({ file_path: path }).eq("id", bill.id);
  if (upd.error) throw fromPostgrest(upd.error);

  const defer = form.get("defer") === "true";
  const extracted = await callCore("/extract-bill", { json: { bill_id: bill.id, defer } });
  return json({ data: { ...extracted, file_path: path } }, { status: 201 });
});
