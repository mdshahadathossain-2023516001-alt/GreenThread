import { ApiError, fromPostgrest } from "@/lib/http";
import { id, route } from "@/lib/route";

// DELETE /api/v1/kb/documents/{id}: a factory_admin removes one of the factory's
// documents (its passages go with it). Shared documents cannot be deleted here.
export const DELETE = route<{ id: string }>({ write: true }, async ({ supabase, params }) => {
  const did = id(params.id, "document");
  const { data, error } = await supabase.from("kb_documents").delete().eq("id", did).select("id");
  if (error) throw fromPostgrest(error);
  if (!data.length) throw new ApiError(404, "not_found", "document not found or you cannot delete it");
  return { data: { id: did, deleted: true } };
});
