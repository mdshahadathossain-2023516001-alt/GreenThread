import { ApiError, fromPostgrest } from "./http";
import type { PassportRow } from "./report";
import type { DB } from "./supabase";

const COLS =
  "id, order_id, factory_id, version, status, payload, sha256, signature, key_id, public_slug, published_at, superseded_at, superseded_reason";

/**
 * The passport a report is built from: the published version, else (for
 * factory roles, whom RLS lets read drafts) the latest draft, clearly marked.
 * Buyers only ever see published or superseded rows.
 */
export async function reportPassport(supabase: DB, orderId: string): Promise<PassportRow> {
  const pub = await supabase.from("passports").select(COLS).eq("order_id", orderId).eq("status", "published").maybeSingle();
  if (pub.error) throw fromPostgrest(pub.error);
  if (pub.data) return pub.data as PassportRow;
  const draft = await supabase
    .from("passports")
    .select(COLS)
    .eq("order_id", orderId)
    .eq("status", "draft")
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (draft.error) throw fromPostgrest(draft.error);
  if (draft.data) return draft.data as PassportRow;
  throw new ApiError(404, "no_passport", "this order has no passport yet; set its allocations first");
}
