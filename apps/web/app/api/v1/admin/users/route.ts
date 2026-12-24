import { AdminUsersQuery } from "@greenthread/schema";
import { fromPostgrest } from "@/lib/http";
import { query, requirePlatformAdmin, route } from "@/lib/route";

// GET /api/v1/admin/users?search=&status=&page=: accounts, newest first (platform admins).
export const GET = route({}, async ({ supabase, req }) => {
  await requirePlatformAdmin(supabase);
  const q = query(req, AdminUsersQuery);
  const { data, error } = await supabase.rpc("admin_list_users", {
    p_search: q.search, p_status: q.status, p_limit: q.limit, p_offset: (q.page - 1) * q.limit,
  });
  if (error) throw fromPostgrest(error);
  return { data: (data ?? []).map(({ total: _total, ...u }) => u), total: data?.[0]?.total ?? 0, page: q.page, limit: q.limit };
});
