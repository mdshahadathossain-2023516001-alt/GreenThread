import { BuildSchedule, ScheduleQuery } from "@greenthread/schema";
import { callCore } from "@/lib/core";
import { fromPostgrest, json } from "@/lib/http";
import { body, id, query, requireRole, route } from "@/lib/route";

const COLS =
  "id, factory_id, date, status, solver_status, reason, peak_weight, slot_minutes, peak_kw_before, peak_kw_after, cost_bdt_before, cost_bdt_after, kg_co2e_before, kg_co2e_after, profile, decided_by, decided_at, decision_reason, actual_peak_kw, verified_at, savings_confirmed, created_at";

// GET /api/v1/factories/{id}/schedules?date=YYYY-MM-DD
// The plan(s) for a day with before/after peak, cost and CO2e, or the latest
// plans when no date is given. Energy roles see drafts; other members see
// accepted plans only (RLS). Savings count only once confirmed by readings.
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, null);
  const q = query(req, ScheduleQuery);
  let sel = supabase.from("schedules").select(COLS).eq("factory_id", fid);
  if (q.date) sel = sel.eq("date", q.date);
  const { data, error } = await sel.order("date", { ascending: false }).order("created_at", { ascending: false }).limit(q.limit);
  if (error) throw fromPostgrest(error);

  const ids = data.map((s) => s.id);
  const jobs = ids.length
    ? await supabase.from("schedule_jobs").select("*").in("schedule_id", ids).order("start_at")
    : { data: [], error: null };
  if (jobs.error) throw fromPostgrest(jobs.error);

  const confirmed = await supabase
    .from("schedules")
    .select("peak_kw_before, actual_peak_kw, cost_bdt_before, cost_bdt_after")
    .eq("factory_id", fid)
    .eq("status", "accepted")
    .eq("savings_confirmed", true);
  if (confirmed.error) throw fromPostgrest(confirmed.error);
  const savings = confirmed.data.reduce(
    (t, s) => ({
      days: t.days + 1,
      cost_bdt: t.cost_bdt + Math.max(0, (s.cost_bdt_before ?? 0) - (s.cost_bdt_after ?? 0)),
      peak_kw_reduction_avg: t.peak_kw_reduction_avg + ((s.peak_kw_before ?? 0) - (s.actual_peak_kw ?? 0)),
    }),
    { days: 0, cost_bdt: 0, peak_kw_reduction_avg: 0 },
  );
  if (savings.days) savings.peak_kw_reduction_avg /= savings.days;

  return {
    data: data.map((s) => ({ ...s, jobs: jobs.data.filter((j) => j.schedule_id === s.id) })),
    confirmed_savings: savings,
    units: { power: "kW", cost: "BDT", emissions: "kg CO2e", slot_minutes: 15 },
  };
});

// POST /api/v1/factories/{id}/schedules {date?, peak_weight?}: build (or rebuild) a draft plan now.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager"]);
  const b = await body(req, BuildSchedule);
  const plan = await callCore("/optimize/schedule", { json: { factory_id: fid, ...b }, timeoutMs: 90_000 });
  return json({ data: plan }, { status: 201 });
});
