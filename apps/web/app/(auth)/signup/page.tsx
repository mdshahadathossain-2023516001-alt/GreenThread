import { Suspense } from "react";
import { SignupForm } from "@/components/auth/SignupForm";
import { googleEnabled } from "@/lib/auth-providers";

export default async function SignupPage() {
  return <Suspense><SignupForm google={await googleEnabled()} /></Suspense>;
}
