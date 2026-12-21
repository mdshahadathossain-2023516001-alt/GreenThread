"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSwitcher } from "@/components/app/LanguageSwitcher";
import { Button } from "@/components/ui";
import { browserClient } from "@/lib/supabase-browser";

function LoginForm() {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const next = useSearchParams().get("next");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await browserClient().auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) return setError(t("failed"));
    // bring back the language saved in the user's profile (sets the gt_lang cookie)
    await fetch("/api/v1/profile", { credentials: "same-origin" }).catch(() => null);
    router.push(next && next.startsWith("/app") ? next : "/app");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl border border-ink-200 bg-white p-6 shadow-sm">
      <div>
        <h1 className="text-xl font-semibold text-brand-800">{t("title")}</h1>
        <p className="text-sm text-ink-600">{t("subtitle")}</p>
      </div>
      <label className="block text-sm font-medium text-ink-800">
        {t("email")}
        <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
          className="mt-1 block w-full rounded-lg border border-ink-300 px-3 py-2 text-base focus:border-brand-500 focus:outline-none" />
      </label>
      <label className="block text-sm font-medium text-ink-800">
        {t("password")}
        <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
          className="mt-1 block w-full rounded-lg border border-ink-300 px-3 py-2 text-base focus:border-brand-500 focus:outline-none" />
      </label>
      {error && <p role="alert" className="text-sm text-alert-600">{error}</p>}
      <Button type="submit" disabled={busy} className="w-full">{busy ? t("signing_in") : t("sign_in")}</Button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-cotton paper px-4">
      <LanguageSwitcher saveToProfile={false} />
      <Suspense>
        <LoginForm />
      </Suspense>
    </main>
  );
}
