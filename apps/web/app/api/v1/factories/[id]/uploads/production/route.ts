import { ProductionMapping } from "@greenthread/schema";
import { callCore } from "@/lib/core";
import { ApiError, fromZod, json } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";
import { fileKind } from "@/lib/file-type";

// POST /api/v1/factories/{id}/uploads/production (multipart: file, mapping JSON):
// production logs (date, line, shift, pieces, line-hours, order) from CSV or Excel.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params, user }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager"]);
  const form = await req.formData().catch(() => {
    throw new ApiError(400, "invalid_form", "send multipart/form-data with file and mapping");
  });
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new ApiError(422, "validation_failed", "file: a CSV or Excel file is required");
  if (file.size > 50 * 1024 * 1024) throw new ApiError(413, "too_large", "files are limited to 50 MB");
  if (!["text", "zip"].includes(await fileKind(file))) throw new ApiError(415, "unsupported_type", "upload a CSV or Excel (.xlsx) file");
  let raw: unknown;
  try {
    raw = JSON.parse(String(form.get("mapping") ?? ""));
  } catch {
    throw new ApiError(422, "validation_failed", "mapping: must be JSON");
  }
  const mapping = ProductionMapping.safeParse(raw);
  if (!mapping.success) throw fromZod(mapping.error);
  const fwd = new FormData();
  fwd.set("factory_id", fid);
  fwd.set("mapping", JSON.stringify(mapping.data));
  fwd.set("user_id", user.id);
  fwd.set("file", file, file.name || "production");
  return json({ data: await callCore("/ingest/production", { form: fwd, timeoutMs: 300_000 }) }, { status: 201 });
});
