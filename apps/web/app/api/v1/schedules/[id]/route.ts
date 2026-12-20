import { DecideSchedule } from "@greenthread/schema";
import { ApiError, fromPostgrest } from "@/lib/http";
import { body, id, route } from "@/lib/route";

// PATCH /api/v1/schedules/{id} {status: accepted|rejected, reason?}
// An energy manager decides a draft once; accepted plans appear in the line view.
export const PATCH = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const sid = id(params.id, "schedule");
  const b = await body(req, DecideSchedule);
  const current = await supabase.from("schedules").select("id, date, status, solver_status").eq("id", sid).maybeSingle();
  if (current.error) throw fromPostgrest(current.error);
  if (!current.data) throw new ApiError(404, "not_found", "schedule not found");
  if (current.data.status !== "draft") throw new ApiError(409, "already_decided", `this plan is already ${current.data.status}`);
  if (b.status === "accepted" && current.data.solver_status === "infeasible") {
    throw new ApiError(422, "infeasible", "this plan keeps the current order because no feasible plan exists; fix the loads first");
  }
  const { data, error } = await supabase
    .from("schedules")
    .update({ status: b.status, decision_reason: b.reason ?? null })
    .eq("id", sid)
    .select("id, date, status, decided_by, decided_at, decision_reason")
    .single();
  // 23505: the database keeps one accepted plan per factory and day
  if (error?.code === "23505") {
    throw new ApiError(409, "day_already_planned",
      `another plan for ${current.data.date} is already accepted; reject that one first to accept this one`);
  }
  // PGRST116: RLS hid the row (not an energy role)
  if (error) throw fromPostgrest(error, "schedule not found or you cannot decide it");
  return { data };
});
