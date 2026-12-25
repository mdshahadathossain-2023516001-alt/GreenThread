import { TeamAddFactoryAdmin } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, id, requirePlatformAdmin, route } from "@/lib/route";

// POST /api/v1/admin/factories/{id}/admins {email}: make a person with an account a factory admin (platform admins).
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  await requirePlatformAdmin(supabase);
  const factory = id(params.id, "factory");
  const b = await body(req, TeamAddFactoryAdmin);
  const { error } = await supabase.rpc("team_add_factory_admin", { p_factory: factory, p_email: b.email });
  if (error) throw fromPostgrest(error);
  return json({ data: { factory_id: factory } }, { status: 201 });
});
