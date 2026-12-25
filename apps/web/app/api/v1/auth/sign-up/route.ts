import { CONFIRM_PATH } from "@/lib/auth-rules";
import { authRoute, checked, refused } from "@/lib/auth-route";
import { ApiError } from "@/lib/http";
import { siteUrl } from "@/lib/site-url";
import { serverClient } from "@/lib/supabase-server";
import { signUpBody } from "@/lib/validation/password";

// POST /api/v1/auth/sign-up {name, email, password}: a new account, always a buyer. Only the name
// is passed on: roles come from a factory admin's invite, and anything else sent is dropped.
export const POST = authRoute(async (body) => {
  const { name, email, password } = checked(signUpBody.safeParse(body));
  const { data, error } = await (await serverClient()).auth.signUp({
    email, password, options: { data: { name }, emailRedirectTo: `${siteUrl()}${CONFIRM_PATH}` },
  });
  if (error) throw refused(error, "sign-up");
  // with confirmation on, Supabase answers for a registered email with a user that has no identities
  if (data.user?.identities?.length === 0) throw new ApiError(409, "exists", "an account with this email may already exist");
  return { data: { email } };
});
