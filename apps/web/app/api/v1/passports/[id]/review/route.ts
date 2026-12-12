import { ReviewPassport } from "@greenthread/schema";
import { fromPostgrest } from "@/lib/http";
import { body, id, route } from "@/lib/route";

// POST /api/v1/passports/{id}/review {decision: approve|reject, comment?, cleared: [{flag_id, note}]}
// Only a compliance officer. Approval needs every blocking flag cleared with a note;
// rejection needs a reason. Approver, time and comment are stored and audited.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const pid = id(params.id, "passport");
  const b = await body(req, ReviewPassport);
  const { data, error } = await supabase.rpc("review_passport", {
    p_passport: pid, p_decision: b.decision, p_comment: b.comment ?? null, p_cleared: b.cleared,
  });
  if (error) throw fromPostgrest(error, "passport not found");
  return { data };
});
