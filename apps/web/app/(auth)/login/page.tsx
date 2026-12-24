import { Suspense } from "react";
import { LoginForm } from "@/components/auth/LoginForm";
import { googleEnabled } from "@/lib/auth-providers";

export default async function LoginPage() {
  return <Suspense><LoginForm google={await googleEnabled()} /></Suspense>;
}
