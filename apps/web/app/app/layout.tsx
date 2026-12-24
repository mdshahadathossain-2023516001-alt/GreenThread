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
  const [{ data: status }, { data: platformAdmin }, { data: adminNeedsCode }] = await Promise.all([supabase.rpc("my_account_status"), supabase.rpc("is_platform_admin"), supabase.rpc("platform_admin_needs_code")]);
  const { t } = await getT("common");
  return (
    <I18nProvider locale={await getLocale()}>
      <ToastProvider>
        <div className="min-h-dvh bg-canvas paper text-fg">
          <header className="sticky top-0 z-20 border-b border-line bg-surface">
            <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
              <Link href="/app" className="flex items-center gap-2 rounded-card font-semibold text-heading focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
                <span aria-hidden="true" className="inline-block size-5 rounded-full bg-brand-700 ring-2 ring-edge-brand" />
                {t("app_name")}
              </Link>
              <div className="flex items-center gap-3">
                <LanguageSwitcher />
                <UserMenu email={data.user.email ?? ""} platformAdmin={platformAdmin === true || adminNeedsCode === true} />
              </div>
            </div>
          </header>
          {status === "restricted" && (
            <div role="status" className="border-b border-dashed border-line-heavy bg-surface">
              <p className="mx-auto max-w-7xl px-4 py-2.5 text-sm text-fg-2 sm:px-6">
                <span aria-hidden="true">! </span><strong className="font-semibold">{t("restricted.title")}</strong> {t("restricted.body")}
              </p>
            </div>
          )}
          <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
        </div>
      </ToastProvider>
    </I18nProvider>
  );
}
