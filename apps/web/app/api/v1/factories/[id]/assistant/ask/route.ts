import { AskQuestion } from "@greenthread/schema";
import { coreError, coreFetch } from "@/lib/core";
import { body, id, rateLimit, requireRole, route } from "@/lib/route";

// POST /api/v1/factories/{id}/assistant/ask {question, thread_id?}
// Streams the core service's server-sent events straight through to the
// browser. The user's own access token goes along, so the assistant's tools
// and document search run under the user's row-level security.
export const POST = route<{ id: string }>({}, async ({ supabase, req, params, accessToken }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager", "merchandiser", "auditor"]);
  await rateLimit(supabase, "assistant");
  const b = await body(req, AskQuestion);
  const res = await coreFetch("/assistant/ask", {
    body: JSON.stringify({ factory_id: fid, question: b.question, thread_id: b.thread_id ?? null }),
    contentType: "application/json",
    userToken: accessToken,
  });
  if (!res.ok || !res.body) throw await coreError(res);
  return new Response(res.body, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
});
