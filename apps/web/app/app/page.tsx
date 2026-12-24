import Link from "next/link";
import { redirect } from "next/navigation";
import { MyInvites, type MyInvite } from "@/components/app/MyInvites";
import { intlLocale } from "@/lib/i18n/config";
import { getT } from "@/lib/i18n/server";
import { SOURCE_TYPES, sourceShares, type SourceType } from "@/lib/figure";
import { serverClient } from "@/lib/supabase-server";

// /app: choose a factory. Each card shows the factory's tariff class and this
// month's emissions with their data sources. All reads go through the user's own
// session (RLS): tariffs, tariff_templates, and the same emissions_summary
// function the dashboard's /api/v1 route uses.
export default async function FactoryPicker() {
  const supabase = await serverClient();
  const { data: auth } = await supabase.auth.getUser();
  const { t, locale } = await getT("common");
  const [{ data: members }, { data: myInvites }, { data: buyerOf }] = await Promise.all([
    supabase.from("factory_members").select("factory_id, role, valid_until").eq("user_id", auth.user!.id),
    supabase.rpc("my_invites"),
    supabase.from("buyer_org_members").select("role, buyer_org_id").eq("user_id", auth.user!.id),
  ]);
  const invites = (myInvites ?? []) as MyInvite[];
  const { data: orgNames } = buyerOf?.length ? await supabase.from("buyer_orgs").select("id, name").in("id", buyerOf.map((m) => m.buyer_org_id)) : { data: [] };
  const orgs = (orgNames ?? []).map((o) => ({ ...o, admin: buyerOf!.some((m) => m.buyer_org_id === o.id && m.role === "buyer_admin") }));
  const active = (members ?? []).filter((m) => !m.valid_until || new Date(m.valid_until) > new Date());
  const { data: factories } = active.length
    ? await supabase.from("factories").select("id, name, city, country").in("id", active.map((m) => m.factory_id))
    : { data: [] };
  if (factories?.length === 1 && !invites.length && !orgs.length) redirect(`/app/f/${factories[0].id}`);
  const role = new Map(active.map((m) => [m.factory_id, m.role]));

  // this month, from the 1st (UTC)
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const ids = (factories ?? []).map((f) => f.id);
  const [{ data: tariffs }, months] = await Promise.all([
    ids.length
      ? supabase.from("tariffs").select("factory_id, template_id, name, valid_from").in("factory_id", ids).eq("active", true).order("valid_from", { ascending: false })
      : Promise.resolve({ data: [] as { factory_id: string; template_id: string | null; name: string; valid_from: string }[] }),
    Promise.all(ids.map((id) => supabase.rpc("emissions_summary", { p_factory: id, p_from: from, p_to: now.toISOString(), p_group: ["month"] }))),
  ]);
  const templateIds = [...new Set((tariffs ?? []).map((x) => x.template_id).filter((x): x is string => !!x))];
  const { data: templates } = templateIds.length
    ? await supabase.from("tariff_templates").select("id, class_code, name").in("id", templateIds)
    : { data: [] as { id: string; class_code: string | null; name: string }[] };
  const tariffOf = new Map<string, string>();
  for (const x of tariffs ?? []) {
    if (tariffOf.has(x.factory_id)) continue;   // newest first
    const tpl = templates?.find((y) => y.id === x.template_id);
    tariffOf.set(x.factory_id, tpl?.class_code || tpl?.name || x.name);
  }
  const monthOf = new Map(ids.map((id, i) => {
    const rows = months[i].data ?? [];
    const kg = rows.reduce((s, r) => s + (r.kg_co2e ?? 0), 0);
    const w = (k: "metered_share" | "bill_share" | "filled_share" | "simulated_share") => kg ? rows.reduce((s, r) => s + (r.kg_co2e ?? 0) * (r[k] ?? 0), 0) / kg : 0;
    return [id, { kg, shares: kg ? sourceShares({ shares: { measured: w("metered_share"), bill: w("bill_share"), estimated: w("filled_share"), simulated: w("simulated_share") } }) : null }];
  }));
  const loc = intlLocale(locale);
  const num = (v: number, d = 1) => new Intl.NumberFormat(loc, { maximumFractionDigits: d, minimumFractionDigits: d }).format(v);
  const pct = (v: number) => new Intl.NumberFormat(loc, { style: "percent", maximumFractionDigits: 0 }).format(v);

  return (
    <div className="space-y-6">
      {(!!factories?.length || (!invites.length && !orgs.length)) && <h1 className="font-display text-h2 font-medium text-heading">{t("choose_factory")}</h1>}
      {invites.length > 0 && <MyInvites invites={invites} />}
      {orgs.length > 0 && (
        <section aria-label={t("buyer_orgs.title")} className="space-y-3">
          <h2 className="font-display text-h3 font-medium text-heading">{t("buyer_orgs.title")}</h2>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {orgs.map((o) => (
              <li key={o.id} className="rounded-card border border-line bg-surface p-5">
                <p className="font-semibold text-heading">{o.name}</p>
                <p className="text-sm text-muted">{t(`roles.${o.admin ? "buyer_admin" : "buyer"}`)}</p>
                {o.admin && <Link href={`/app/buyer/${o.id}`} className="mt-3 inline-block text-sm font-medium text-link underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">{t("buyer_orgs.manage")}</Link>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!factories?.length ? (!invites.length && !orgs.length && (
        <p className="rounded-card border border-dashed border-line-strong bg-surface p-6 text-muted">{t("no_factories")}</p>
      )) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {factories.map((f) => {
            const m = monthOf.get(f.id);
            const shares = m?.shares;
            return (
              <li key={f.id}>
                <Link href={`/app/f/${f.id}`}
                  className="group block h-full rounded-card border border-line bg-surface p-5 transition-colors hover:border-brand-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
                  <p className="ledger text-subtle">{t("picker.tariff")} · {tariffOf.get(f.id) ?? t("picker.no_tariff")}</p>
                  <p className="mt-1 font-semibold text-heading group-hover:text-link">{f.name}</p>
                  <p className="text-sm text-muted">{[f.city, f.country].filter(Boolean).join(", ")} · {t(`roles.${role.get(f.id)}`)}</p>
                  <div className="mt-4 border-t border-line-soft pt-4">
                    <p className="text-xs text-muted">{t("picker.this_month")}</p>
                    {m?.kg ? (
                      <p className="mt-0.5 font-display text-h3 font-medium tabular-nums text-fg">{num(m.kg / 1000)} <span className="font-sans text-sm font-normal text-subtle">{t("units.t_co2e")}</span></p>
                    ) : (
                      <p className="mt-0.5 text-sm text-subtle">{t("picker.no_data")}</p>
                    )}
                    {shares && (
                      <>
                        <div aria-hidden="true" className="mt-3 flex h-1.5 overflow-hidden rounded-full bg-sunken">
                          {SOURCE_TYPES.filter((s) => shares[s] > 0).map((s) => <span key={s} className={`fill-${s} block h-full`} style={{ width: `${shares[s] * 100}%` }} />)}
                        </div>
                        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                          <span className="sr-only">{t("picker.sources")}:</span>
                          {SOURCE_TYPES.filter((s) => shares[s] >= 0.005).map((s: SourceType) => (
                            <span key={s}>{t(`provenance.${s}`)} {pct(shares[s])}</span>
                          ))}
                        </p>
                      </>
                    )}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
