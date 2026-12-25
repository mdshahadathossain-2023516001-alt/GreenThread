"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle, usePasswordText } from "./AuthParts";
import { GoogleButton } from "./GoogleButton";
import { Button, Input } from "@/components/ui";
import { authMessage, nameError, passwordProblems, type AuthMessage, type FieldError, type PasswordProblem } from "@/lib/auth-rules";
import { browserClient } from "@/lib/supabase-browser";

export function SignupForm({ google }: { google: boolean }) {
  const { t } = useTranslation("auth");
  const passwordText = usePasswordText();
  const router = useRouter();
  const params = useSearchParams();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(params.get("email") ?? "");   // from an invite
  const [password, setPassword] = useState("");
  const [fields, setFields] = useState<{ name: FieldError | null; password: PasswordProblem[] }>({ name: null, password: [] });
  const [error, setError] = useState<AuthMessage | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const bad = { name: nameError(name), password: passwordProblems(password) };
    setFields(bad);
    setError(null);
    if (bad.name || bad.password.length) return;
    setBusy(true);
    // Only a name is sent. Roles come from a factory admin's invite, never from here.
    const { data, error } = await browserClient().auth.signUp({
      email: email.trim(), password,
      options: { data: { name: name.trim() }, emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    // with confirmation on, Supabase answers for a registered email with a user that has no identities
    const problem = error ? authMessage(error) : data.user?.identities?.length === 0 ? "exists" : null;
    if (problem) {
      setBusy(false);
      return setError(problem);
    }
    if (data.session) {   // confirmation is off (local development): already signed in
      router.push("/app");
      router.refresh();
    } else {
      router.push(`/check-email?email=${encodeURIComponent(email.trim())}`);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <AuthTitle title={t("signup.title")}>{t("signup.subtitle")}</AuthTitle>
      {error && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
      <Input label={t("signup.name")} required autoComplete="name" value={name} onChange={(e) => setName(e.target.value)}
        error={fields.name ? t(`errors.${fields.name}`) : undefined} />
      <Input label={t("email")} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} hint={t("signup.email_hint")} />
      <Input label={t("password")} type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)}
        hint={t("password_hint")} error={passwordText(fields.password)} />
      <Button type="submit" loading={busy} className="w-full">{busy ? t("signup.busy") : t("signup.submit")}</Button>
      {google && <GoogleButton next={null} email={email} onError={setError} />}
      <p className="border-t border-line pt-4 text-sm text-muted">{t("have_account")} <AuthLink href="/login">{t("sign_in")}</AuthLink></p>
    </form>
  );
}
