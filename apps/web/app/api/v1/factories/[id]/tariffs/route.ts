import { TariffInput } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, id, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/tariffs: tariffs, the active one first.
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, null);
  const { data, error } = await supabase
    .from("tariffs")
    .select("*")
    .eq("factory_id", fid)
    .order("active", { ascending: false })
    .order("valid_from", { ascending: false })
    .limit(50);
  if (error) throw fromPostgrest(error);
  return { data };
});

// POST /api/v1/factories/{id}/tariffs: enter the tariff from the factory's bill.
// It becomes the active tariff; the previous one is kept for history.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager"]);
  const b = await body(req, TariffInput);
  const off = await supabase.from("tariffs").update({ active: false }).eq("factory_id", fid).eq("active", true).select("id");
  if (off.error) throw fromPostgrest(off.error);
  const { data, error } = await supabase
    .from("tariffs")
    .insert({ ...b, factory_id: fid, active: true })
    .select()
    .single();
  if (error) {
    // put the previous tariff back so the factory is never left without one
    if (off.data.length) await supabase.from("tariffs").update({ active: true }).eq("id", off.data[0].id);
    throw fromPostgrest(error);
  }
  return json({ data }, { status: 201 });
});
