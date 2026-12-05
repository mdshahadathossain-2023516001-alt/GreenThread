"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { send } from "@/lib/api-client";
import { LOCALES, LOCALE_COOKIE, type Locale } from "@/lib/i18n/config";

/** EN / বাংলা switch in the header. Saved to the user's profile (and a cookie for
 *  server rendering); `saveToProfile=false` only sets the cookie (public pages). */
export function LanguageSwitcher({ saveToProfile = true }: { saveToProfile?: boolean }) {
  const { t, i18n } = useTranslation("common");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function choose(lang: Locale) {
    if (lang === i18n.language || busy) return;
    setBusy(true);
    try {
      if (saveToProfile) await send("/api/v1/profile", "PUT", { preferred_language: lang });
      else document.cookie = `${LOCALE_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
    } catch {
      document.cookie = `${LOCALE_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
    } finally {
      setBusy(false);
      router.refresh();
    }
  }
  return (
    <div role="group" aria-label={t("language")} className="inline-flex rounded-lg p-0.5 ring-1 ring-ink-200">
      {LOCALES.map((l) => (
        <button key={l} type="button" lang={l} onClick={() => choose(l)} aria-pressed={i18n.language === l} disabled={busy}
          className={`rounded-md px-2 py-1 text-xs font-medium ${i18n.language === l ? "bg-brand-700 text-white" : "text-ink-700 hover:bg-ink-100"}`}>
          {t(`languages.${l}`)}
        </button>
      ))}
    </div>
  );
}
