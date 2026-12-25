"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle } from "@/components/auth/AuthParts";
import { Button, Input } from "@/components/ui";
import { authProblem } from "@/lib/auth-problem";
import { RESET_LINK_PATH, messageField, refusal, resetLinkError, type AuthMessage } from "@/lib/auth-rules";
import { browserClient } from "@/lib/supabase-browser";
import { email as emailRule, fieldProblem, type FieldProblem } from "@/lib/validation/password";

function ForgotForm() {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<AuthMessage | null>(resetLinkError(params.get("error")));
  const [field, setField] = useState<FieldProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const bad = fieldProblem(emailRule, email);
    setField(bad);
    setError(null);
    if (bad) return box.current?.focus();
    setBusy(true);
    const client = browserClient();
    // Supabase answers the same for an email without an account and sends nothing, so ask first
    const why = refusal((await client.rpc("reset_refused", { p_email: email.trim() })).data);
    const { error } = why ? { error: null } : await client.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}${RESET_LINK_PATH}`,
    });
    if (why || error) {
      setBusy(false);
      setError(why ?? authProblem(error!));
      return box.current?.focus();
    }
    router.push(`/check-email?for=reset&email=${encodeURIComponent(email.trim())}`);
  }

  const atEmail = messageField(error) === "email";
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <AuthTitle title={t("forgot.title")}>{t("forgot.subtitle")}</AuthTitle>
      {error && !atEmail && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
      <Input label={t("email")} type="email" required autoComplete="email" value={email} ref={box} onChange={(e) => setEmail(e.target.value)}
        error={field ? t(`field.${field}`) : atEmail ? t(`errors.${error!}`) : undefined} />
      {error === "no_account" && <p className="text-sm"><AuthLink href={`/signup?email=${encodeURIComponent(email.trim())}`}>{t("signup.link")}</AuthLink></p>}
      <Button type="submit" loading={busy} className="w-full">{t("forgot.submit")}</Button>
      <p className="border-t border-line pt-4 text-sm"><AuthLink href="/login">{t("back_to_login")}</AuthLink></p>
    </form>
  );
}

export default function ForgotPasswordPage() {
  return <Suspense><ForgotForm /></Suspense>;
}
