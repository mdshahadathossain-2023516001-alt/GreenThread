import { TeamCreateFactory } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, requirePlatformAdmin, route } from "@/lib/route";

// GET /api/v1/admin/factories: every factory with its admins (platform admins).
export const GET = route({}, async ({ supabase }) => {
  await requirePlatformAdmin(supabase);
  const { data, error } = await supabase.rpc("team_list_factories");
  if (error) throw fromPostgrest(error);
  return { data: data ?? [] };
});

// POST /api/v1/admin/factories {name, city, admin_email}: a new factory and its first admin,
// who must already have an account (platform admins).
export const POST = route({ write: true }, async ({ supabase, req }) => {
  await requirePlatformAdmin(supabase);
  const b = await body(req, TeamCreateFactory);
  const { data, error } = await supabase.rpc("team_create_factory", { p_name: b.name, p_city: b.city ?? "", p_admin_email: b.admin_email });
  if (error) throw fromPostgrest(error);
  return json({ data: { id: data } }, { status: 201 });
});
