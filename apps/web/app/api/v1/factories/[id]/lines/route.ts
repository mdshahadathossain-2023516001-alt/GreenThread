import { CreateLine, Pagination } from "@greenthread/schema";
import { afterCursorFilter, decodeCursor, fromPostgrest, json, page } from "@/lib/http";
import { body, id, query, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/lines
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, null);
  const q = query(req, Pagination);
  let sel = supabase.from("lines").select("*").eq("factory_id", fid);
  const c = decodeCursor(q.cursor);
  if (c) sel = sel.or(afterCursorFilter("created_at", "asc", c));
  const { data, error } = await sel.order("created_at").order("id").limit(q.limit + 1);
  if (error) throw fromPostgrest(error);
  return page(data, q.limit, "created_at");
});

// POST /api/v1/factories/{id}/lines: factory_admin adds a line.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const b = await body(req, CreateLine);
  const { data, error } = await supabase.from("lines").insert({ factory_id: fid, name: b.name, type: b.type }).select().single();
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});
