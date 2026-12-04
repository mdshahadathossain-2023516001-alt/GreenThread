import { UpdateRecommendation } from "@greenthread/schema";
import { fromPostgrest } from "@/lib/http";
import { body, id, route } from "@/lib/route";

// PATCH /api/v1/recommendations/{id}: mark done, or rejected with a reason.
// Rejections lower the score of similar recommendations in the next run.
export const PATCH = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const rid = id(params.id, "recommendation");
  const b = await body(req, UpdateRecommendation);
  const { data, error } = await supabase
    .from("recommendations")
    .update({ status: b.status, status_reason: b.reason ?? null })
    .eq("id", rid)
    .select()
    .single();
  // PGRST116 here means no visible row, or RLS hid it from a non energy manager.
  if (error) throw fromPostgrest(error, "recommendation not found");
  return { data };
});
