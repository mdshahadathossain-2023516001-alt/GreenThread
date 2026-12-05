import { getT } from "@/lib/i18n/server";

export default async function NotFound() {
  const { t } = await getT("common");
  return (
    <main className="wrap">
      <h1>{t("not_found.title")}</h1>
      <p className="muted">{t("not_found.body")}</p>
    </main>
  );
}
