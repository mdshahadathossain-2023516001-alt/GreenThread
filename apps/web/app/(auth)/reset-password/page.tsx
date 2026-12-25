"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthLink, AuthNotice, AuthTitle, usePasswordText } from "@/components/auth/AuthParts";
import { Button, Input } from "@/components/ui";
import { Spinner } from "@/components/ui/Spinner";
import { RESET_PATH, authMessage, passwordProblems, type AuthMessage, type FieldError, type PasswordProblem } from "@/lib/auth-rules";
import { needsCode } from "@/lib/mfa";
import { browserClient } from "@/lib/supabase-browser";

// Reached from the emailed link: /auth/callback has signed the person in.
export default function ResetPasswordPage() {
  const { t } = useTranslation("auth");
  const passwordText = usePasswordText();
  const router = useRouter();
  const [ready, setReady] = useState<"loading" | "yes" | "no">("loading");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [fields, setFields] = useState<{ password: PasswordProblem[]; again: FieldError | null }>({ password: [], again: null });
  const [error, setError] = useState<AuthMessage | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const { auth } = browserClient();
    Promise.all([auth.getUser(), auth.getSession()]).then(([{ data }, { data: s }]) => {
      if (!live) return;
      // with two-step sign-in, the emailed link alone does not change the password
      if (needsCode(data.user, s.session?.access_token)) return router.replace(`/two-step?next=${encodeURIComponent(RESET_PATH)}`);
      setReady(data.user ? "yes" : "no");
    }, () => live && setReady("no"));
    return () => { live = false; };
  }, [router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const bad = { password: passwordProblems(password), again: password !== again ? "password_mismatch" as const : null };
    setFields(bad);
    setError(null);
    if (bad.password.length || bad.again) return;
    setBusy(true);
    const auth = browserClient().auth;
    const { error } = await auth.updateUser({ password });
    if (error) {
      setBusy(false);
      return setError(authMessage(error));
    }
    await auth.signOut({ scope: "global" });   // every device, this one included
    router.push("/login?reset=done");
    router.refresh();
  }

  if (ready === "loading") return <p className="flex items-center gap-2 text-sm text-muted"><Spinner />{t("reset.loading")}</p>;
  if (ready === "no") {
    return (
      <div className="space-y-5">
        <AuthTitle title={t("reset.title")} />
        <AuthNotice tone="error">{t("errors.link_invalid")}</AuthNotice>
        <p className="text-sm"><AuthLink href="/forgot-password">{t("reset.request")}</AuthLink></p>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="space-y-5">
      <AuthTitle title={t("reset.title")}>{t("reset.subtitle")}</AuthTitle>
      {error && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
      <Input label={t("reset.password")} type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)}
        hint={t("password_hint")} error={passwordText(fields.password)} />
      <Input label={t("reset.again")} type="password" required autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)}
        error={fields.again ? t(`errors.${fields.again}`) : undefined} />
      <Button type="submit" loading={busy} className="w-full">{t("reset.submit")}</Button>
    </form>
  );
}
