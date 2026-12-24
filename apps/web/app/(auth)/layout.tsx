import Link from "next/link";
import { I18nProvider } from "@/components/I18nProvider";
import { LanguageSwitcher } from "@/components/app/LanguageSwitcher";
import { getT } from "@/lib/i18n/server";

// The account screens (sign in, sign up, email links, passwords): one cotton card on
// the ink surface with the woven grid. "(auth)" is not part of the address. The forms
// translate on the client.
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const { t, locale } = await getT("common");
  return (
    <I18nProvider locale={locale}>
      <div className="woven flex min-h-dvh flex-col bg-brand-900">
        <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2 rounded-card font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
            <span aria-hidden="true" className="inline-block size-5 rounded-full bg-brand-500 ring-2 ring-brand-100" />
            {t("app_name")}
          </Link>
          <div className="rounded-card bg-surface p-1"><LanguageSwitcher saveToProfile={false} /></div>
        </header>
        <main className="flex flex-1 items-center justify-center px-4 pb-16 pt-6">
          <div className="paper w-full max-w-md rounded-card border border-line bg-canvas p-6 text-fg shadow-lg sm:p-8">{children}</div>
        </main>
      </div>
    </I18nProvider>
  );
}
