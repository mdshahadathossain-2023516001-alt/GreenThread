"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle } from "@/components/auth/AuthParts";
import { Button } from "@/components/ui";
import { authProblem } from "@/lib/auth-problem";
import { CONFIRM_PATH, RESET_LINK_PATH, type AuthMessage } from "@/lib/auth-rules";
import { browserClient } from "@/lib/supabase-browser";

/** Supabase sends one email per address per minute, so the button waits as long. */
const WAIT_SECONDS = 60;
/** A local Supabase keeps every email in Mailpit; nothing reaches a real inbox. */
const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/`);
const MAILPIT = "http://127.0.0.1:54324";

function CheckEmail() {
  const { t, i18n } = useTranslation("auth");
  const params = useSearchParams();
  const email = params.get("email") ?? "";
  const reset = params.get("for") === "reset";
  const [wait, setWait] = useState(WAIT_SECONDS);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<AuthMessage | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  async function resend() {
    setBusy(true);
    const auth = browserClient().auth;
    const { origin } = window.location;
    const { error } = await (reset
      ? auth.resetPasswordForEmail(email, { redirectTo: `${origin}${RESET_LINK_PATH}` })
      : auth.resend({ type: "signup", email, options: { emailRedirectTo: `${origin}${CONFIRM_PATH}` } })
    );
    setBusy(false);
    setSent(!error);
    setError(error ? authProblem(error) : null);
    setWait(WAIT_SECONDS);
  }

  const seconds = new Intl.NumberFormat(i18n.language === "bn" ? "bn-BD" : "en-GB").format(wait);
  return (
    <div className="space-y-5">
      <AuthTitle title={t("check.title")}>{reset ? t("check.reset") : t("check.signup")}</AuthTitle>
      {email && (
        <div className="rounded-card border border-line bg-surface px-3 py-3">
          <p className="text-xs text-muted">{t("check.sent_to")}</p>
          <p className="break-all font-ledger text-lg font-medium text-heading">{email}</p>
          <p className="mt-1 text-sm">{t("check.wrong")} <AuthLink href={reset ? "/forgot-password" : `/signup?email=${encodeURIComponent(email)}`}>{t("check.change")}</AuthLink></p>
        </div>
      )}
      {LOCAL && <AuthNotice>{t("check.local")} <a href={MAILPIT} className="font-medium underline underline-offset-4">{MAILPIT}</a></AuthNotice>}
      <p className="text-sm text-muted">{t("check.help")}</p>
      {error && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
      {sent && <AuthNotice>{t("check.sent")}</AuthNotice>}
      {email && (
        <Button type="button" variant="secondary" className="w-full" loading={busy} disabled={wait > 0} onClick={resend}>
          {wait > 0 ? t("check.wait", { seconds }) : t("check.resend")}
        </Button>
      )}
      <p className="border-t border-line pt-4 text-sm"><AuthLink href="/login">{t("back_to_login")}</AuthLink></p>
    </div>
  );
}

export default function CheckEmailPage() {
  return <Suspense><CheckEmail /></Suspense>;
}
