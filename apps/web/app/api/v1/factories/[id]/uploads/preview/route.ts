import { callCore } from "@/lib/core";
import { ApiError, json } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";
import { fileKind } from "@/lib/file-type";

// POST /api/v1/factories/{id}/uploads/preview (multipart: file): columns and the first
// rows of a CSV or Excel file, for the column-mapping screen.
export const POST = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager"]);
  const form = await req.formData().catch(() => {
    throw new ApiError(400, "invalid_form", "send multipart/form-data with a file");
  });
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new ApiError(422, "validation_failed", "file: a CSV or Excel file is required");
  if (file.size > 50 * 1024 * 1024) throw new ApiError(413, "too_large", "files are limited to 50 MB");
  if (!["text", "zip"].includes(await fileKind(file))) throw new ApiError(415, "unsupported_type", "upload a CSV or Excel (.xlsx) file");
  const fwd = new FormData();
  fwd.set("file", file, file.name || "upload");
  return json({ data: await callCore("/ingest/preview", { form: fwd }) });
});
