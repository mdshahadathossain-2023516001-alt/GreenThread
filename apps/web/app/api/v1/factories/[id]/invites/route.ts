import { fromPostgrest } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/invites: invites nobody has used yet (factory_admin).
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const { data, error } = await supabase.from("factory_invites").select("id, email, role, valid_until, created_at, expires_at")
    .eq("factory_id", fid).is("accepted_at", null).is("revoked_at", null).order("expires_at", { ascending: false }).limit(100);
  if (error) throw fromPostgrest(error);
  return { data };
});
