import { FlexibleLoadPatch } from "@greenthread/schema";
import { ApiError, fromPostgrest } from "@/lib/http";
import { body, id, route } from "@/lib/route";

// PATCH /api/v1/flexible-loads/{id}
export const PATCH = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const lid = id(params.id, "flexible load");
  const b = await body(req, FlexibleLoadPatch);
  if (!Object.keys(b).length) throw new ApiError(422, "validation_failed", "nothing to change");
  const { data, error } = await supabase.from("flexible_loads").update(b).eq("id", lid).select().single();
  if (error) throw fromPostgrest(error, "flexible load not found");
  return { data };
});

// DELETE /api/v1/flexible-loads/{id}
export const DELETE = route<{ id: string }>({ write: true }, async ({ supabase, params }) => {
  const lid = id(params.id, "flexible load");
  const { data, error } = await supabase.from("flexible_loads").delete().eq("id", lid).select("id");
  if (error) throw fromPostgrest(error);
  if (!data.length) throw new ApiError(404, "not_found", "flexible load not found");
  return { data: { id: lid, deleted: true } };
});
