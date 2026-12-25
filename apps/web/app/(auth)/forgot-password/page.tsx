"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle } from "@/components/auth/AuthParts";
import { Button, Input } from "@/components/ui";
import { RESET_PATH, authMessage, refusal, resetLinkError, type AuthMessage } from "@/lib/auth-rules";
import { browserClient } from "@/lib/supabase-browser";

function ForgotForm() {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<AuthMessage | null>(resetLinkError(params.get("error")));
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const client = browserClient();
    // Supabase answers the same for an email without an account and sends nothing, so ask first
    const why = refusal((await client.rpc("reset_refused", { p_email: email.trim() })).data);
    const { error } = why ? { error: null } : await client.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(RESET_PATH)}`,
    });
    if (why || error) {
      setBusy(false);
      return setError(why ?? authMessage(error!));
    }
    router.push(`/check-email?for=reset&email=${encodeURIComponent(email.trim())}`);
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <AuthTitle title={t("forgot.title")}>{t("forgot.subtitle")}</AuthTitle>
      {error && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
      {error === "no_account" && <p className="text-sm"><AuthLink href={`/signup?email=${encodeURIComponent(email.trim())}`}>{t("signup.link")}</AuthLink></p>}
      <Input label={t("email")} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Button type="submit" loading={busy} className="w-full">{t("forgot.submit")}</Button>
      <p className="border-t border-line pt-4 text-sm"><AuthLink href="/login">{t("back_to_login")}</AuthLink></p>
    </form>
  );
}

export default function ForgotPasswordPage() {
  return <Suspense><ForgotForm /></Suspense>;
}
