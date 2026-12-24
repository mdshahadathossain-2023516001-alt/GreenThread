import { SetAccountStatus } from "@greenthread/schema";
import { fromPostgrest } from "@/lib/http";
import { body, id, requirePlatformAdmin, route } from "@/lib/route";

// PATCH /api/v1/admin/users/{id} {status, reason}: change an account's status (platform
// admins). Suspending or banning also signs the person out on every device.
export const PATCH = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  await requirePlatformAdmin(supabase);
  const user = id(params.id, "user");
  const b = await body(req, SetAccountStatus);
  const { data, error } = await supabase.rpc("set_account_status", { p_user: user, p_status: b.status, p_reason: b.reason });
  if (error) throw fromPostgrest(error);
  return { data };
});
