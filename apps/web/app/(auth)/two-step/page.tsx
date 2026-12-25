"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthNotice, AuthTitle } from "@/components/auth/AuthParts";
import { SignOut } from "@/components/app/SignOut";
import { Button, Input } from "@/components/ui";
import { authProblem } from "@/lib/auth-problem";
import { afterCode, type AuthMessage } from "@/lib/auth-rules";
import { browserClient } from "@/lib/supabase-browser";

/** The second step of signing in: the code from the authenticator app. proxy.ts sends people here. */
function TwoStep() {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const next = afterCode(useSearchParams().get("next"));
  const [code, setCode] = useState("");
  const [error, setError] = useState<AuthMessage | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { mfa } = browserClient().auth;
    const { data } = await mfa.listFactors();
    const factor = data?.totp[0];   // only the finished ones
    const { error } = factor ? await mfa.challengeAndVerify({ factorId: factor.id, code: code.trim() }) : { error: null };
    if (error) {
      setBusy(false);
      setCode("");
      return setError(authProblem(error));
    }
    await fetch("/api/v1/profile").catch(() => null);   // the saved language, as after a sign-in without a code
    router.push(next);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <AuthTitle title={t("two_step.title")}>{t("two_step.subtitle")}</AuthTitle>
      {error && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
      <Input label={t("two_step.code")} required autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="\s*[0-9]{6}\s*" maxLength={8}
        value={code} onChange={(e) => setCode(e.target.value)} />
      <Button type="submit" loading={busy} disabled={busy || !code.trim()} className="w-full">{t("two_step.submit")}</Button>
      <div className="space-y-2 border-t border-line pt-4 text-sm text-muted">
        <p>{t("two_step.lost")}</p>
        <SignOut className="font-medium text-link underline underline-offset-4 hover:no-underline" />
      </div>
    </form>
  );
}

export default function TwoStepPage() {
  return <Suspense><TwoStep /></Suspense>;
}
