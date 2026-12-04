import { ReviewBill } from "@greenthread/schema";
import { ApiError, fromPostgrest } from "@/lib/http";
import { body, id, route } from "@/lib/route";

// PATCH /api/v1/bills/{id}: an energy manager corrects and approves (or rejects)
// an extracted bill. Approval spreads the bill into emissions (database trigger).
export const PATCH = route<{ id: string }>({ write: true }, async ({ supabase, req, params, user }) => {
  const billId = id(params.id, "bill");
  const b = await body(req, ReviewBill);
  const { data: bill, error: e1 } = await supabase.from("bills").select("id, factory_id, status").eq("id", billId).maybeSingle();
  if (e1) throw fromPostgrest(e1);
  if (!bill) throw new ApiError(404, "not_found", "bill not found");
  if (bill.status === "approved") throw new ApiError(409, "already_approved", "approved bills cannot be changed; upload a corrected bill");

  const { status, ...fields } = b;
  const patch = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  const { data, error } = await supabase
    .from("bills")
    .update({ ...patch, status, reviewed_by: user.id, reviewed_at: new Date().toISOString() })
    .eq("id", billId)
    .select()
    .single();
  if (error) throw fromPostgrest(error, "bill not found");
  return { data };
});
