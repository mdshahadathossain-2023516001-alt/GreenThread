"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle } from "./AuthParts";
import { GoogleButton } from "./GoogleButton";
import { Button, Input } from "@/components/ui";
import { callbackError, safeNext, type AuthMessage } from "@/lib/auth-rules";
import { passwordSignIn } from "@/lib/password-sign-in";
import { browserClient } from "@/lib/supabase-browser";

export function LoginForm({ google }: { google: boolean }) {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState(params.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<AuthMessage | null>(callbackError(params.get("error")));
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const problem = await passwordSignIn(browserClient(), email.trim(), password);
    if (problem) {
      setBusy(false);
      return setError(problem);
    }
    // bring back the language saved in the user's profile (sets the gt_lang cookie)
    await fetch("/api/v1/profile", { credentials: "same-origin" }).catch(() => null);
    router.push(safeNext(params.get("next")));
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <AuthTitle title={t("title")}>{t("subtitle")}</AuthTitle>
      {params.get("reset") === "done" && !error && <AuthNotice>{t("reset.done")}</AuthNotice>}
      {params.get("confirmed") === "1" && !error && <AuthNotice>{t("confirmed")}</AuthNotice>}
      {error && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
      {error === "not_confirmed" && (
        <p className="text-sm"><AuthLink href={`/check-email?email=${encodeURIComponent(email.trim())}`}>{t("check.resend")}</AuthLink></p>
      )}
      {(error === "wrong_password" || error === "no_password") && <p className="text-sm"><AuthLink href="/forgot-password">{t("reset.request")}</AuthLink></p>}
      {error === "no_account" && <p className="text-sm"><AuthLink href={`/signup?email=${encodeURIComponent(email.trim())}`}>{t("signup.link")}</AuthLink></p>}
      <Input label={t("email")} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Input label={t("password")} type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <Button type="submit" loading={busy} className="w-full">{busy ? t("signing_in") : t("sign_in")}</Button>
      {google && <GoogleButton next={params.get("next")} email={email} onError={setError} />}
      <div className="space-y-2 border-t border-line pt-4 text-sm text-muted">
        <p><AuthLink href="/forgot-password">{t("forgot.link")}</AuthLink></p>
        <p>{t("no_account")} <AuthLink href="/signup">{t("signup.link")}</AuthLink></p>
      </div>
    </form>
  );
}
