import { fromPostgrest } from "@/lib/http";
import { loadOrder, requireRole, route } from "@/lib/route";

// GET /api/v1/orders/{id}/passports: every version with its review state and flags
// (factory roles and compliance officers).
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const order = await loadOrder(supabase, params.id);
  await requireRole(supabase, order.factory_id, ["factory_admin", "merchandiser", "auditor", "compliance_officer"]);
  const { data, error } = await supabase
    .from("passports")
    .select("id, version, status, public_slug, published_at, submitted_by, submitted_at, approved_by, approved_at, approval_comment, rejected_by, rejected_at, rejection_reason, superseded_at, superseded_reason, created_at, payload->warnings, payload->data_quality, payload->schema")
    .eq("order_id", order.id)
    .order("version", { ascending: false });
  if (error) throw fromPostgrest(error);
  const ids = data.map((p) => p.id);
  const flags = ids.length
    ? await supabase.from("passport_flags").select("*").in("passport_id", ids).order("created_at")
    : { data: [], error: null };
  if (flags.error) throw fromPostgrest(flags.error);
  return { data: data.map((p) => ({ ...p, flags: flags.data.filter((f) => f.passport_id === p.id) })) };
});
