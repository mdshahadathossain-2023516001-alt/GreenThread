import { ApiError } from "@/lib/http";
import { route } from "@/lib/route";

// Everyone is a buyer: orders are shared with a person's email, so nobody creates organisations here.
export const POST = route({}, async () => {
  throw new ApiError(403, "managed_by_team", "Managed by the GreenThread team.");
});
