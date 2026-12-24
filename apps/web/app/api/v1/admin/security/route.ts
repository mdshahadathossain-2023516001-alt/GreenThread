import { AdminSecurityQuery } from "@greenthread/schema";
import { fromPostgrest } from "@/lib/http";
import { query, requirePlatformAdmin, route } from "@/lib/route";

// GET /api/v1/admin/security?event=&page=: failed and blocked sign-ins, admin grants and
// status changes, newest first, with an alert for each network that fails too often.
export const GET = route({}, async ({ supabase, req }) => {
  await requirePlatformAdmin(supabase);
  const q = query(req, AdminSecurityQuery);
  const [events, alerts] = await Promise.all([
    supabase.rpc("admin_security_events", { p_event: q.event, p_limit: q.limit, p_offset: (q.page - 1) * q.limit }),
    supabase.rpc("admin_security_alerts"),
  ]);
  if (events.error) throw fromPostgrest(events.error);
  if (alerts.error) throw fromPostgrest(alerts.error);
  return { data: events.data.map(({ total: _total, ...e }) => e), alerts: alerts.data, total: events.data[0]?.total ?? 0, page: q.page, limit: q.limit };
});
