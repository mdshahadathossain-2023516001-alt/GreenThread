import { fromPostgrest } from "@/lib/http";
import { route } from "@/lib/route";

// GET /api/v1/invites: invites waiting for the signed-in person's confirmed email.
export const GET = route({}, async ({ supabase }) => {
  const { data, error } = await supabase.rpc("my_invites");
  if (error) throw fromPostgrest(error);
  return { data };
});
