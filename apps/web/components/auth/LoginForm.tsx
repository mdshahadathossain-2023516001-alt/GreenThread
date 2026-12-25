"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle } from "./AuthParts";
import { GoogleButton } from "./GoogleButton";
import { PasswordField } from "./PasswordField";
import { Button, Input } from "@/components/ui";
import { authProblem } from "@/lib/auth-problem";
import { CONFIRM_PATH, callbackError, messageField, safeNext, type AuthMessage } from "@/lib/auth-rules";
import { passwordSignIn } from "@/lib/password-sign-in";
import { browserClient } from "@/lib/supabase-browser";
import { email as emailRule, fieldProblem, loginPassword, type FieldProblem } from "@/lib/validation/password";

export function LoginForm({ google }: { google: boolean }) {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState(params.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [fields, setFields] = useState<{ email: FieldProblem | null; password: FieldProblem | null }>({ email: null, password: null });
  const [error, setError] = useState<AuthMessage | null>(callbackError(params.get("error")));
  const [fromLink, setFromLink] = useState(params.get("error") === "link");
  const [busy, setBusy] = useState<"sign-in" | "resend" | null>(null);
  const emailBox = useRef<HTMLInputElement>(null), passwordBox = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const bad = { email: fieldProblem(emailRule, email), password: fieldProblem(loginPassword, password) };
    setFields(bad);
    setError(null);
    setFromLink(false);
    if (bad.email || bad.password) return (bad.email ? emailBox : passwordBox).current?.focus();
    setBusy("sign-in");
    const problem = await passwordSignIn(browserClient(), email.trim(), password);
    if (problem) {
      setBusy(null);
      setPassword("");
      setError(problem);
      return passwordBox.current?.focus();
    }
    // bring back the language saved in the user's profile (sets the gt_lang cookie)
    await fetch("/api/v1/profile", { credentials: "same-origin" }).catch(() => null);
    router.push(safeNext(params.get("next")));
    router.refresh();
  }

  async function resend() {
    setBusy("resend");
    const { error } = await browserClient().auth.resend({ type: "signup", email: email.trim(), options: { emailRedirectTo: `${window.location.origin}${CONFIRM_PATH}` } });
    if (!error) return router.push(`/check-email?email=${encodeURIComponent(email.trim())}`);
    setBusy(null);
    setError(authProblem(error));
  }

  const atEmail = messageField(error) === "email";
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <AuthTitle title={t("title")}>{t("subtitle")}</AuthTitle>
      {params.get("reset") === "done" && !error && <AuthNotice>{t("reset.done")}</AuthNotice>}
      {params.get("confirmed") === "1" && !error && <AuthNotice>{t("confirmed")}</AuthNotice>}
      {error && !atEmail && <AuthNotice tone="error">{t(`errors.${error}`)}{fromLink && <span className="mt-1 block">{t("link_help")}</span>}</AuthNotice>}
      {error === "not_confirmed" && (
        <Button type="button" variant="secondary" className="w-full" loading={busy === "resend"} onClick={resend}>{t("check.resend_confirmation")}</Button>
      )}
      <Input label={t("email")} type="email" required autoComplete="email" value={email} ref={emailBox} onChange={(e) => setEmail(e.target.value)}
        error={fields.email ? t(`field.${fields.email}`) : atEmail ? t(`errors.${error!}`) : undefined} />
      <PasswordField label={t("password")} autoComplete="current-password" value={password} ref={passwordBox} onChange={(e) => setPassword(e.target.value)}
        hint={t("field.password_length")} error={fields.password ? t(`field.${fields.password}`) : undefined} />
      <Button type="submit" loading={busy === "sign-in"} disabled={!!busy} className="w-full">{busy === "sign-in" ? t("signing_in") : t("sign_in")}</Button>
      {google && <GoogleButton next={params.get("next")} email={email} onError={setError} />}
      <div className="space-y-2 border-t border-line pt-4 text-sm text-muted">
        <p><AuthLink href="/forgot-password">{t("forgot.link")}</AuthLink></p>
        <p>{t("no_account")} <AuthLink href="/signup">{t("signup.link")}</AuthLink></p>
      </div>
    </form>
  );
}
