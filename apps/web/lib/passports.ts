import { ApiError, fromPostgrest } from "./http";
import type { PassportRow } from "./report";
import type { DB } from "./supabase";

const COLS =
  "id, order_id, factory_id, version, status, payload, sha256, signature, key_id, public_slug, published_at, superseded_at, superseded_reason";

/**
 * The passport a report is built from: the published version, else (for
 * factory roles, whom RLS lets read unpublished passports) the latest one being
 * worked on (draft, in review or approved), clearly marked as not signed.
 * Buyers read through buyer_passport(): published only, limited to the fields
 * the factory shares with them (buyer_access.share_fields).
 */
export async function reportPassport(supabase: DB, orderId: string): Promise<PassportRow> {
  const pub = await supabase.from("passports").select(COLS).eq("order_id", orderId).eq("status", "published").maybeSingle();
  if (pub.error) throw fromPostgrest(pub.error);
  if (pub.data) return pub.data as PassportRow;
  const shared = await supabase.rpc("buyer_passport", { p_order: orderId });
  if (shared.error) throw fromPostgrest(shared.error);
  if (shared.data) {
    const b = shared.data as Record<string, unknown>;
    return { ...(b as unknown as PassportRow), factory_id: "", superseded_at: null, superseded_reason: null };
  }
  const draft = await supabase
    .from("passports")
    .select(COLS)
    .eq("order_id", orderId)
    .in("status", ["draft", "in_review", "approved"])
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (draft.error) throw fromPostgrest(draft.error);
  if (draft.data) return draft.data as PassportRow;
  throw new ApiError(404, "no_passport", "this order has no passport yet; set its allocations first");
}
