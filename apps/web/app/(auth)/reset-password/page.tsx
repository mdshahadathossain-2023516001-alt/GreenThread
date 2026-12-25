import { redirect } from "next/navigation";
import { ResetForm } from "@/components/auth/ResetForm";
import { recoverySession } from "@/lib/auth-finish";
import { RESET_PATH } from "@/lib/auth-rules";
import { needsCode } from "@/lib/mfa";

export const dynamic = "force-dynamic";

// Reached from the emailed link: /auth/confirm has signed the person in and marked the session.
export default async function ResetPasswordPage() {
  const session = await recoverySession();
  // with two-step sign-in, the emailed link alone does not change the password
  if (session && needsCode(session.user, session.accessToken)) redirect(`/two-step?next=${encodeURIComponent(RESET_PATH)}`);
  return <ResetForm valid={!!session} />;
}
