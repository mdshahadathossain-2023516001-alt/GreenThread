import { coreError, coreFetch } from "@/lib/core";
import { fromPostgrest, json } from "@/lib/http";
import { id, route } from "@/lib/route";

// GET /api/v1/passports/{id}/text: the latest AI-written summary (RLS: factory members).
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const pid = id(params.id, "passport");
  const { data, error } = await supabase
    .from("passport_texts")
    .select("id, status, summary_en, summary_bn, points, attempts, unverified, model, created_at")
    .eq("passport_id", pid)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw fromPostgrest(error);
  return { data: data[0] ?? null };
});

// POST /api/v1/passports/{id}/text: write the English and Bangla summary (Sonnet,
// prompts/passport_writer.md). The core service keeps it only when every number in
// it is in the payload. Factory admins, compliance officers and merchandisers;
// 429 ai_budget_exceeded once the factory's monthly AI budget is spent.
export const POST = route<{ id: string }>({ write: true }, async ({ params, accessToken }) => {
  const pid = id(params.id, "passport");
  const res = await coreFetch("/ai/passport-text", {
    body: JSON.stringify({ passport_id: pid }), contentType: "application/json", userToken: accessToken, timeoutMs: 240_000,
  });
  if (!res.ok) throw await coreError(res);
  return json({ data: await res.json() }, { status: 201 });
});
