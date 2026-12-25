import { endRecovery, recoverySession } from "@/lib/auth-finish";
import { authRoute, checked, refused } from "@/lib/auth-route";
import { ApiError } from "@/lib/http";
import { needsCode } from "@/lib/mfa";
import { newPasswordBody } from "@/lib/validation/password";

// POST /api/v1/auth/new-password {password}: from the emailed reset link only. Signs out every device.
export const POST = authRoute(async (body) => {
  const { password } = checked(newPasswordBody.safeParse(body));
  const session = await recoverySession();
  if (!session) throw new ApiError(401, "link_invalid", "open the reset link again");
  if (needsCode(session.user, session.accessToken)) throw new ApiError(403, "code_needed", "enter the code from your authenticator app first");
  const { auth } = session.supabase;
  const { error } = await auth.updateUser({ password });
  if (error) throw refused(error, "new password");
  await auth.signOut({ scope: "global" });
  await endRecovery();
  return { data: { changed: true } };
});
