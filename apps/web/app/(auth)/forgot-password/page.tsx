"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle } from "@/components/auth/AuthParts";
import { Button, Input } from "@/components/ui";
import { RESET_PATH } from "@/lib/auth-rules";
import { browserClient } from "@/lib/supabase-browser";

function ForgotForm() {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    // The reply is the same whatever Supabase answers: a "too soon" error, for
    // example, only happens for an email that has an account.
    await browserClient().auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(RESET_PATH)}`,
    }).catch(() => null);
    router.push(`/check-email?for=reset&email=${encodeURIComponent(email.trim())}`);
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <AuthTitle title={t("forgot.title")}>{t("forgot.subtitle")}</AuthTitle>
      {params.get("error") === "link" && <AuthNotice tone="error">{t("errors.link_invalid")}</AuthNotice>}
      <Input label={t("email")} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Button type="submit" loading={busy} className="w-full">{t("forgot.submit")}</Button>
      <p className="border-t border-line pt-4 text-sm"><AuthLink href="/login">{t("back_to_login")}</AuthLink></p>
    </form>
  );
}

export default function ForgotPasswordPage() {
  return <Suspense><ForgotForm /></Suspense>;
}
