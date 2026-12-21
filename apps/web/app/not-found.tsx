import Link from "next/link";
import { getT } from "@/lib/i18n/server";

export default async function NotFound() {
  const { t } = await getT("common");
  return (
    <main className="flex min-h-dvh items-center bg-cotton px-4 text-ink-900">
      <div className="mx-auto max-w-md">
        <p className="ledger text-ink-500">404</p>
        <h1 className="mt-2 font-display text-h1 font-medium text-brand-900">{t("not_found.title")}</h1>
        <p className="mt-3 text-ink-700">{t("not_found.body")}</p>
        <p className="mt-6"><Link href="/" className="font-medium text-brand-700 underline underline-offset-4 hover:text-brand-800">{t("app_name")}</Link></p>
      </div>
    </main>
  );
}
