import { ApiError, fromPostgrest } from "@/lib/http";
import { route } from "@/lib/route";

// Factories and their first admin are created only in Supabase: admin_create_factory().
export const POST = route({}, async () => {
  throw new ApiError(403, "managed_by_team", "Managed by the GreenThread team.");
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
