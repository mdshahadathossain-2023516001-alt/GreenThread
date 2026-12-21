import Link from "next/link";
import { redirect } from "next/navigation";
import { SignOut } from "@/components/app/SignOut";
import { LanguageSwitcher } from "@/components/app/LanguageSwitcher";
import { I18nProvider } from "@/components/I18nProvider";
import { ToastProvider } from "@/components/ui/Toast";
import { getLocale, getT } from "@/lib/i18n/server";
import { serverClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await serverClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const { t } = await getT("common");
  return (
    <I18nProvider locale={await getLocale()}>
      <ToastProvider>
        <div className="min-h-dvh bg-cotton paper text-ink-900">
          <header className="sticky top-0 z-10 border-b border-ink-200 bg-white/95 backdrop-blur">
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-2">
              <Link href="/app" className="flex items-center gap-2 font-semibold text-brand-800">
                <span aria-hidden className="inline-block h-5 w-5 rounded-full bg-brand-700 ring-2 ring-accent-500" />
                {t("app_name")}
              </Link>
              <div className="flex items-center gap-2">
                <LanguageSwitcher />
                <span className="hidden text-sm text-ink-500 sm:inline">{data.user.email}</span>
                <SignOut />
              </div>
            </div>
          </header>
          <main className="mx-auto max-w-6xl px-4 py-4 sm:py-6">{children}</main>
        </div>
      </ToastProvider>
    </I18nProvider>
  );
}
