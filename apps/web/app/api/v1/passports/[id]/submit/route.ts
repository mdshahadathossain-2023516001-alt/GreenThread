import { fromPostgrest } from "@/lib/http";
import { id, route } from "@/lib/route";

// POST /api/v1/passports/{id}/submit: a merchandiser or factory admin sends a draft
// to the compliance officer. The plausibility checks run and their flags come back.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, params }) => {
  const pid = id(params.id, "passport");
  const { data, error } = await supabase.rpc("submit_passport_for_review", { p_passport: pid });
  if (error) throw fromPostgrest(error, "passport not found");
  const flags = await supabase.from("passport_flags").select("*").eq("passport_id", pid).order("created_at");
  if (flags.error) throw fromPostgrest(flags.error);
  return { data: { passport: data, flags: flags.data } };
});
