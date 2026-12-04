import { z } from "zod";
import { Pagination } from "@greenthread/schema";
import { afterCursorFilter, decodeCursor, fromPostgrest, page } from "@/lib/http";
import { id, query, requireRole, route } from "@/lib/route";

const Q = Pagination.extend({ status: z.enum(["open", "done", "rejected", "all"]).default("open") });

// GET /api/v1/factories/{id}/recommendations?status=open: ranked fixes, best first.
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, null);
  const q = query(req, Q);
  let sel = supabase.from("recommendations").select("*").eq("factory_id", fid);
  if (q.status !== "all") sel = sel.eq("status", q.status);
  const c = decodeCursor(q.cursor);
  if (c) sel = sel.or(afterCursorFilter("score", "desc", c));
  const { data, error } = await sel
    .order("score", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    .limit(q.limit + 1);
  if (error) throw fromPostgrest(error);
  return page(data.map((r) => ({ ...r, score: r.score ?? 0 })), q.limit, "score");
});
