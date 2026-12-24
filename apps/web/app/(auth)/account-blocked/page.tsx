import { AuthLink, AuthTitle } from "@/components/auth/AuthParts";
import { getT } from "@/lib/i18n/server";

// Where proxy.ts sends a suspended or banned account after signing it out. The
// address only picks the text: it says nothing about any account.
export default async function AccountBlocked({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { t } = await getT("auth");
  const kind = (await searchParams).status === "banned" ? "banned" : "suspended";
  const support = process.env.SUPPORT_EMAIL?.trim();
  return (
    <div className="space-y-5">
      <AuthTitle title={t(`blocked.${kind}_title`)}>{t(`blocked.${kind}_body`)}</AuthTitle>
      <div className="rounded-card border border-line bg-surface px-4 py-3 text-sm">
        <p className="font-medium text-fg">{t("blocked.help_title")}</p>
        <p className="mt-1 text-muted">{support ? t("blocked.help_email") : t("blocked.help_team")}</p>
        {support && <p className="mt-2 break-all"><AuthLink href={`mailto:${support}`}>{support}</AuthLink></p>}
      </div>
      <p className="border-t border-line pt-4 text-sm"><AuthLink href="/login">{t("back_to_login")}</AuthLink></p>
    </div>
  );
}
