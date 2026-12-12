import { ApiError, fromPostgrest } from "@/lib/http";
import { id, route } from "@/lib/route";

const TEN_MINUTES = 600;

// GET /api/v1/bills/{id}/file: a signed URL to the bill file that expires after
// 10 minutes. Bills sit in a private Storage bucket; RLS decides who may sign.
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const bid = id(params.id, "bill");
  const bill = await supabase.from("bills").select("id, file_path").eq("id", bid).maybeSingle();
  if (bill.error) throw fromPostgrest(bill.error);
  if (!bill.data?.file_path) throw new ApiError(404, "not_found", "bill file not found");
  const signed = await supabase.storage.from("bills").createSignedUrl(bill.data.file_path, TEN_MINUTES);
  if (signed.error || !signed.data) throw new ApiError(403, "forbidden", "you cannot open this bill file");
  return { data: { url: signed.data.signedUrl, expires_in: TEN_MINUTES } };
});
