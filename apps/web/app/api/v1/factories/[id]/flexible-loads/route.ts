import { FlexibleLoadInput } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, id, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/flexible-loads: jobs the scheduler may move.
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, null);
  const { data, error } = await supabase.from("flexible_loads").select("*").eq("factory_id", fid).order("name").limit(200);
  if (error) throw fromPostgrest(error);
  return { data };
});

// POST /api/v1/factories/{id}/flexible-loads
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager"]);
  const b = await body(req, FlexibleLoadInput);
  const { data, error } = await supabase
    .from("flexible_loads")
    .insert({ ...b, factory_id: fid, line_id: b.line_id ?? null, machine_id: b.machine_id ?? null, after_load_id: b.after_load_id ?? null })
    .select()
    .single();
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});
