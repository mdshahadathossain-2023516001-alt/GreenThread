import Link from "next/link";
import { redirect } from "next/navigation";
import { I18nProvider } from "@/components/I18nProvider";
import { LanguageSwitcher } from "@/components/app/LanguageSwitcher";
import { UserMenu } from "@/components/app/UserMenu";
import { ToastProvider } from "@/components/ui/Toast";
import { getLocale, getT } from "@/lib/i18n/server";
import { serverClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

// The signed-in app: a top bar (home, language, account) over the cotton page.
// Factory screens add their own left rail (app/app/f/[fid]/layout.tsx).
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await serverClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const { t } = await getT("common");
  return (
    <I18nProvider locale={await getLocale()}>
      <ToastProvider>
        <div className="min-h-dvh bg-cotton paper text-ink-900">
          <header className="sticky top-0 z-20 border-b border-ink-200 bg-white">
            <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
              <Link href="/app" className="flex items-center gap-2 rounded-card font-semibold text-brand-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500">
                <span aria-hidden="true" className="inline-block size-5 rounded-full bg-brand-700 ring-2 ring-brand-200" />
                {t("app_name")}
              </Link>
              <div className="flex items-center gap-3">
                <LanguageSwitcher />
                <UserMenu email={data.user.email ?? ""} />
              </div>
            </div>
          </header>
          <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
        </div>
      </ToastProvider>
    </I18nProvider>
  );
}
