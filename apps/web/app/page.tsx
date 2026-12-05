import Link from "next/link";
import { getT } from "@/lib/i18n/server";

export default async function Home() {
  const { t } = await getT("common");
  return (
    <main className="wrap">
      <p className="eyebrow">{t("app_name")}</p>
      <h1>{t("home.title")}</h1>
      <p className="muted">{t("home.body")}</p>
      <p><Link href="/app">{t("home.open_app")}</Link></p>
    </main>
  );
}
