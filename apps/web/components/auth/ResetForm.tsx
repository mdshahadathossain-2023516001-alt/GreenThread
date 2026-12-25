"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle, send } from "./AuthParts";
import { NewPasswordFields } from "./PasswordField";
import { Button } from "@/components/ui";
import { messageField, type AuthMessage } from "@/lib/auth-rules";
import { passwordProblems } from "@/lib/validation/password";

export function ResetForm({ valid }: { valid: boolean }) {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const [pw, setPw] = useState({ password: "", again: "" });
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<AuthMessage | null>(valid ? null : "link_invalid");
  const [busy, setBusy] = useState(false);
  const password = useRef<HTMLInputElement>(null), again = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    setError(null);
    if (passwordProblems(pw.password).length) return password.current?.focus();
    if (pw.password !== pw.again) return again.current?.focus();
    setBusy(true);
    const problem = await send("new-password", { password: pw.password });
    if (!problem) {
      router.push("/login?reset=done");   // signed out on every device, this one included
      router.refresh();
      return;
    }
    setBusy(false);
    setTried(false);
    setPw({ password: "", again: "" });
    setError(problem.message ?? "password_weak");
    password.current?.focus();
  }

  if (error === "link_invalid") {
    return (
      <div className="space-y-5">
        <AuthTitle title={t("reset.title")} />
        <AuthNotice tone="error">{t("errors.link_invalid")}</AuthNotice>
        <p className="text-sm"><AuthLink href="/forgot-password">{t("reset.request")}</AuthLink></p>
      </div>
    );
  }
  const at = messageField(error);
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <AuthTitle title={t("reset.title")}>{t("reset.subtitle")}</AuthTitle>
      {error && !at && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
      <NewPasswordFields label={t("reset.password")} again={t("reset.again")} value={pw} onChange={setPw} tried={tried}
        error={at === "password" ? t(`errors.${error!}`) : undefined} passwordRef={password} againRef={again} />
      <Button type="submit" loading={busy} disabled={passwordProblems(pw.password).length > 0} className="w-full">{t("reset.submit")}</Button>
    </form>
  );
}
