import { ReviewBuyerOrg } from "@greenthread/schema";
import { fromPostgrest } from "@/lib/http";
import { body, id, requirePlatformAdmin, route } from "@/lib/route";

// POST /api/v1/admin/buyer-orgs/{id}/verify {verified, note?, email_domain?}: verify an
// organisation, or reject it with a reason (platform admins).
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  await requirePlatformAdmin(supabase);
  const org = id(params.id, "buyer organisation");
  const b = await body(req, ReviewBuyerOrg);
  const { error } = await supabase.rpc("review_buyer_org", { p_buyer_org: org, p_verified: b.verified, p_note: b.note ?? null, p_email_domain: b.email_domain ?? null });
  if (error) throw fromPostgrest(error);
  return { data: { id: org, verified: b.verified } };
});
