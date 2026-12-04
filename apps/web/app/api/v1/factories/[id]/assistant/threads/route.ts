import { Pagination } from "@greenthread/schema";
import { afterCursorFilter, decodeCursor, fromPostgrest, page } from "@/lib/http";
import { id, query, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/assistant/threads: the caller's saved conversations
// in this factory, newest first. Threads are private to their author (RLS).
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, null);
  const q = query(req, Pagination);
  let sel = supabase.from("assistant_threads").select("id, title, language, created_at, updated_at").eq("factory_id", fid);
  const c = decodeCursor(q.cursor);
  if (c) sel = sel.or(afterCursorFilter("updated_at", "desc", c));
  const { data, error } = await sel.order("updated_at", { ascending: false }).order("id", { ascending: false }).limit(q.limit + 1);
  if (error) throw fromPostgrest(error);
  return page(data, q.limit, "updated_at");
});
