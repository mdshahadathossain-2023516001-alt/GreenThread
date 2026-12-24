import { ApiError } from "@/lib/http";
import { route } from "@/lib/route";

// Buyer organisations are created only in Supabase: create_buyer_org_admin().
export const POST = route({}, async () => {
  throw new ApiError(403, "managed_by_team", "Managed by the GreenThread team.");
});
