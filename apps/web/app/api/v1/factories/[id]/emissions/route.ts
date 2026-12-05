import { EmissionsQuery } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { id, query, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/emissions?from&to&group=line,source,day
// Dashboard data aggregated from emissions_hourly. Day and month buckets use
// the factory's time zone. Each row carries the share of energy that was
// metered, gap-filled or estimated (from bills).
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, null);
  const q = query(req, EmissionsQuery);
  const started = performance.now();
  const { data, error } = await supabase.rpc("emissions_summary", {
    p_factory: fid,
    p_from: new Date(q.from).toISOString(),
    p_to: new Date(q.to).toISOString(),
    p_group: q.group,
  });
  if (error) throw fromPostgrest(error);
  const totals = data.reduce(
    (t, r) => ({ kg_co2e: t.kg_co2e + (r.kg_co2e ?? 0) }),
    { kg_co2e: 0 },
  );
  return json(
    {
      data,
      totals,
      group: q.group,
      from: q.from,
      to: q.to,
      // charts label axes from here: energy is per source (kWh, m3, L), emissions in kg CO2e
      units: { kg_co2e: "kg CO2e", energy: Object.fromEntries(data.filter((r) => r.energy_source).map((r) => [r.energy_source, r.unit])) },
    },
    { headers: { "server-timing": `db;dur=${(performance.now() - started).toFixed(1)}`, "cache-control": "private, max-age=60" } },
  );
});
