"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle, send } from "./AuthParts";
import { GoogleButton } from "./GoogleButton";
import { NewPasswordFields } from "./PasswordField";
import { Button, Input } from "@/components/ui";
import { messageField, type AuthMessage } from "@/lib/auth-rules";
import { email as emailRule, fieldProblem, passwordProblems, personName, type FieldProblem } from "@/lib/validation/password";

export function SignupForm({ google }: { google: boolean }) {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const params = useSearchParams();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(params.get("email") ?? "");   // from an invite
  const [pw, setPw] = useState({ password: "", again: "" });
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<AuthMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const box = { name: useRef<HTMLInputElement>(null), email: useRef<HTMLInputElement>(null), password: useRef<HTMLInputElement>(null), again: useRef<HTMLInputElement>(null) };
  // once sent, each message follows what is typed and goes away when it is right
  const bad = { name: tried ? fieldProblem(personName, name) : null, email: tried ? fieldProblem(emailRule, email) : null };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    setError(null);
    const first = fieldProblem(personName, name) ? box.name : fieldProblem(emailRule, email) ? box.email
      : passwordProblems(pw.password).length ? box.password : pw.password !== pw.again ? box.again : null;
    if (first) return first.current?.focus();
    setBusy(true);
    // Only a name goes along. Roles come from a factory admin's invite, never from here.
    const problem = await send("sign-up", { name, email, password: pw.password });
    if (!problem) {
      router.push(`/check-email?email=${encodeURIComponent(email.trim())}`);
      return;
    }
    setBusy(false);
    setTried(false);
    setPw({ password: "", again: "" });
    const m = problem.message ?? (problem.fields.password ? "password_weak" : problem.fields.email ? "email_invalid" : "generic");
    setError(m);
    box[messageField(m) ?? "password"].current?.focus();
  }

  const at = messageField(error);
  const text = (field: FieldProblem | null) => field ? t(`field.${field}`) : undefined;
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <AuthTitle title={t("signup.title")}>{t("signup.subtitle")}</AuthTitle>
      {error && !at && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
      <Input label={t("signup.name")} required autoComplete="name" value={name} ref={box.name} onChange={(e) => setName(e.target.value)} error={text(bad.name)} />
      <Input label={t("email")} type="email" required autoComplete="email" value={email} ref={box.email} onChange={(e) => { setEmail(e.target.value); setError(null); }}
        hint={t("signup.email_hint")} error={text(bad.email) ?? (at === "email" ? t(`errors.${error!}`) : undefined)} />
      <NewPasswordFields label={t("password")} again={t("signup.again")} value={pw} onChange={setPw} tried={tried}
        error={at === "password" ? t(`errors.${error!}`) : undefined} passwordRef={box.password} againRef={box.again} />
      <Button type="submit" loading={busy} disabled={passwordProblems(pw.password).length > 0} className="w-full">{busy ? t("signup.busy") : t("signup.submit")}</Button>
      {google && <GoogleButton next={null} email={email} onError={setError} />}
      <p className="border-t border-line pt-4 text-sm text-muted">{t("have_account")} <AuthLink href="/login">{t("sign_in")}</AuthLink></p>
    </form>
  );
}
