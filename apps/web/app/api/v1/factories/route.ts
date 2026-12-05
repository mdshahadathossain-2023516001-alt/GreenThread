import { CreateFactory } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, route } from "@/lib/route";

// POST /api/v1/factories: create a factory; the caller becomes factory_admin.
export const POST = route({ write: true }, async ({ supabase, req }) => {
  const b = await body(req, CreateFactory);
  const { data, error } = await supabase.rpc("create_factory", {
    p_name: b.name,
    p_country: b.country,
    p_city: b.city ?? null,
    p_mib_id: b.mib_id ?? null,
    p_timezone: b.timezone,
  });
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});

// GET /api/v1/factories: the caller's factories with their role (for the factory picker).
export const GET = route({}, async ({ supabase, user }) => {
  const m = await supabase.from("factory_members").select("factory_id, role, valid_until").eq("user_id", user.id);
  if (m.error) throw fromPostgrest(m.error);
  const active = m.data.filter((r) => !r.valid_until || new Date(r.valid_until) > new Date());
  if (!active.length) return { data: [] };
  const f = await supabase.from("factories").select("id, name, city, country, timezone").in("id", active.map((r) => r.factory_id));
  if (f.error) throw fromPostgrest(f.error);
  const role = new Map(active.map((r) => [r.factory_id, r.role]));
  return { data: f.data.map((x) => ({ ...x, role: role.get(x.id) })).sort((a, b) => a.name.localeCompare(b.name)) };
});
