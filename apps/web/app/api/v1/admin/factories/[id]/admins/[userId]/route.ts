import { fromPostgrest } from "@/lib/http";
import { id, requirePlatformAdmin, route } from "@/lib/route";

// DELETE /api/v1/admin/factories/{id}/admins/{userId}: take an admin's access to the factory away
// (platform admins). The last admin stays.
export const DELETE = route<{ id: string; userId: string }>({ write: true }, async ({ supabase, params }) => {
  await requirePlatformAdmin(supabase);
  const factory = id(params.id, "factory"), user = id(params.userId, "user");
  const { error } = await supabase.rpc("team_remove_factory_admin", { p_factory: factory, p_user: user });
  if (error) throw fromPostgrest(error);
  return { data: { factory_id: factory, user_id: user } };
});
