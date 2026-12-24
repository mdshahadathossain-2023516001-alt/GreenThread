import { CsvMapping } from "@greenthread/schema";
import { callCore } from "@/lib/core";
import { ApiError, fromZod, json } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";
import { fileKind } from "@/lib/file-type";

const MAX_BYTES = 50 * 1024 * 1024;

// POST /api/v1/factories/{id}/uploads/csv (multipart: file, mapping JSON).
// Validated here, then forwarded to the ingestion service.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params, user }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager"]);

  const form = await req.formData().catch(() => {
    throw new ApiError(400, "invalid_form", "send multipart/form-data with file and mapping");
  });
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(422, "validation_failed", "file: a CSV file is required");
  if (file.size === 0) throw new ApiError(422, "validation_failed", "file: the CSV is empty");
  if (file.size > MAX_BYTES) throw new ApiError(413, "too_large", "CSV files are limited to 50 MB");
  if (!["text", "zip"].includes(await fileKind(file))) throw new ApiError(415, "unsupported_type", "upload a CSV or Excel (.xlsx) file");

  let mappingRaw: unknown;
  try {
    mappingRaw = JSON.parse(String(form.get("mapping") ?? ""));
  } catch {
    throw new ApiError(422, "validation_failed", "mapping: must be JSON");
  }
  const mapping = CsvMapping.safeParse(mappingRaw);
  if (!mapping.success) throw fromZod(mapping.error);

  if (mapping.data.meter_id) {
    const { data: m } = await supabase.from("meters").select("id").eq("id", mapping.data.meter_id).eq("factory_id", fid).maybeSingle();
    if (!m) throw new ApiError(422, "validation_failed", "mapping.meter_id: meter not found in this factory");
  }

  const fwd = new FormData();
  fwd.set("factory_id", fid);
  fwd.set("mapping", JSON.stringify(mapping.data));
  fwd.set("user_id", user.id);
  fwd.set("file", file, file.name || "upload.csv");
  const result = await callCore("/ingest/csv", { form: fwd, timeoutMs: 300_000 });
  return json({ data: result }, { status: 201 });
});
