import { ApiError, fromPostgrest } from "@/lib/http";
import { id, route } from "@/lib/route";

// GET /api/v1/assistant/threads/{id}: one conversation with its messages and citations.
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const tid = id(params.id, "conversation");
  const t = await supabase.from("assistant_threads").select("*").eq("id", tid).maybeSingle();
  if (t.error) throw fromPostgrest(t.error);
  if (!t.data) throw new ApiError(404, "not_found", "conversation not found");
  const m = await supabase
    .from("assistant_messages")
    .select("id, role, content, citations, tool_calls, not_found, created_at")
    .eq("thread_id", tid)
    .order("created_at")
    .limit(500);
  if (m.error) throw fromPostgrest(m.error);
  return { data: { ...t.data, messages: m.data } };
});

// DELETE /api/v1/assistant/threads/{id}
export const DELETE = route<{ id: string }>({ write: true }, async ({ supabase, params }) => {
  const tid = id(params.id, "conversation");
  const { data, error } = await supabase.from("assistant_threads").delete().eq("id", tid).select("id");
  if (error) throw fromPostgrest(error);
  if (!data.length) throw new ApiError(404, "not_found", "conversation not found");
  return { data: { id: tid, deleted: true } };
});
