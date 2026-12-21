import Link from "next/link";
import { getT } from "@/lib/i18n/server";

export default async function NotFound() {
  const { t } = await getT("common");
  return (
    <main className="flex min-h-dvh items-center bg-canvas px-4 text-fg">
      <div className="mx-auto max-w-md">
        <p className="ledger text-subtle">404</p>
        <h1 className="mt-2 font-display text-h1 font-medium text-heading">{t("not_found.title")}</h1>
        <p className="mt-3 text-fg-3">{t("not_found.body")}</p>
        <p className="mt-6"><Link href="/" className="font-medium text-link underline underline-offset-4 hover:text-heading-2">{t("app_name")}</Link></p>
      </div>
    </main>
  );
}
