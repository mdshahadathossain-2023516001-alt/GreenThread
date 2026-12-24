import { fromPostgrest } from "@/lib/http";
import { requirePlatformAdmin, route } from "@/lib/route";

// GET /api/v1/admin/buyer-orgs: every buyer organisation, undecided ones first (platform admins).
export const GET = route({}, async ({ supabase }) => {
  await requirePlatformAdmin(supabase);
  const { data, error } = await supabase.rpc("admin_list_buyer_orgs");
  if (error) throw fromPostgrest(error);
  return { data };
});
