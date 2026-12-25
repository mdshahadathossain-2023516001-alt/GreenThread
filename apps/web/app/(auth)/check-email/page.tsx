"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle } from "@/components/auth/AuthParts";
import { Button } from "@/components/ui";
import { RESET_PATH, authMessage, type AuthMessage } from "@/lib/auth-rules";
import { browserClient } from "@/lib/supabase-browser";

/** Supabase sends one email per address per minute, so the button waits as long. */
const WAIT_SECONDS = 60;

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
    const back = `${window.location.origin}/auth/callback`;
    const { error } = await (reset
      ? auth.resetPasswordForEmail(email, { redirectTo: `${back}?next=${encodeURIComponent(RESET_PATH)}` })
      : auth.resend({ type: "signup", email, options: { emailRedirectTo: back } })
    );
    setBusy(false);
    setSent(!error);
    setError(error ? authMessage(error) : null);
    setWait(WAIT_SECONDS);
  }

  const seconds = new Intl.NumberFormat(i18n.language === "bn" ? "bn-BD" : "en-GB").format(wait);
  return (
    <div className="space-y-5">
      <AuthTitle title={t("check.title")}>{reset ? t("check.reset") : t("check.signup")}</AuthTitle>
      {email && <p className="break-all rounded-card border border-line bg-surface px-3 py-2 font-ledger text-sm">{email}</p>}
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
