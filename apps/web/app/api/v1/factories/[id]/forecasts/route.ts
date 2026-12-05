import { z } from "zod";
import { fromPostgrest } from "@/lib/http";
import { id, query, requireRole, route } from "@/lib/route";

const Q = z
  .object({ from: z.iso.datetime({ offset: true }).or(z.iso.date()), to: z.iso.datetime({ offset: true }).or(z.iso.date()) })
  .refine((q) => new Date(q.from) < new Date(q.to), { message: "from must be before to", path: ["to"] })
  .refine((q) => new Date(q.to).getTime() - new Date(q.from).getTime() <= 31 * 86400_000, { message: "at most 31 days", path: ["to"] });

// GET /api/v1/factories/{id}/forecasts?from&to: hourly electricity forecast (XGBoost, with
// an 80% band) next to the metered actual, for the forecast-vs-actual chart.
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager", "auditor"]);
  const q = query(req, Q);
  const from = new Date(q.from).toISOString();
  const to = new Date(q.to).toISOString();
  const [fc, actual] = await Promise.all([
    supabase.from("forecasts").select("hour, kwh_forecast, kwh_lower, kwh_upper").eq("factory_id", fid).gte("hour", from).lt("hour", to).limit(20000),
    supabase.rpc("emissions_summary", { p_factory: fid, p_from: from, p_to: to, p_group: ["hour", "source"] }),
  ]);
  if (fc.error) throw fromPostgrest(fc.error);
  if (actual.error) throw fromPostgrest(actual.error);

  const rows = new Map<string, { hour: string; forecast_kwh: number | null; lower_kwh: number | null; upper_kwh: number | null; actual_kwh: number | null }>();
  const at = (h: string) => {
    const k = new Date(h).toISOString();
    if (!rows.has(k)) rows.set(k, { hour: k, forecast_kwh: null, lower_kwh: null, upper_kwh: null, actual_kwh: null });
    return rows.get(k)!;
  };
  for (const f of fc.data) {
    const r = at(f.hour);
    r.forecast_kwh = (r.forecast_kwh ?? 0) + f.kwh_forecast;
    r.lower_kwh = (r.lower_kwh ?? 0) + (f.kwh_lower ?? f.kwh_forecast);
    r.upper_kwh = (r.upper_kwh ?? 0) + (f.kwh_upper ?? f.kwh_forecast);
  }
  for (const a of actual.data) {
    if (a.unit !== "kWh" || !a.bucket_start) continue;
    const r = at(a.bucket_start);
    r.actual_kwh = (r.actual_kwh ?? 0) + (a.energy ?? 0);
  }
  const data = [...rows.values()].sort((a, b) => a.hour.localeCompare(b.hour));
  return { data, units: { energy: "kWh" } };
});
