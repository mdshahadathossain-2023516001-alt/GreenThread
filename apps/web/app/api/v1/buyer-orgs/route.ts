import { CreateBuyerOrg } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, route } from "@/lib/route";

// POST /api/v1/buyer-orgs: a buyer creates their organisation and joins it.
export const POST = route({ write: true }, async ({ supabase, req }) => {
  const b = await body(req, CreateBuyerOrg);
  const { data, error } = await supabase.rpc("create_buyer_org", { p_name: b.name, p_country: b.country ?? null });
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});
