import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { intlLocale, type Locale } from "@/lib/i18n/config";
import { getT } from "@/lib/i18n/server";
import { SOURCE_TYPES, prov, sourceShares, val, type Figure } from "@/lib/figure";
import { checkPassport, getPublicPassport, getPublicPassportText } from "@/lib/public-passport";

export const revalidate = 60;

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ lang?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  return { title: `Carbon passport ${slug}`, robots: { index: false } };
}

type Payload = {
  order?: { po_number?: string; product?: string; pieces?: number };
  factory?: { name?: string; city?: string; country?: string; mib_id?: string };
  period?: { start?: string; end?: string };
  emissions?: { kg_co2e_total?: Figure; kg_co2e_per_piece?: Figure };
  energy_by_source?: { energy_source: string; unit: string; energy: Figure; kg_co2e: Figure }[];
  data_quality?: { score?: number; shares?: Record<string, number>; metered_share?: number; filled_share?: number; estimated_share?: number };
  warnings?: (string | { code: string; note?: string })[];
  emission_factors?: { energy_source: string; country: string; kg_co2e_per_unit: number; unit: string; source_name: string;
                       verified?: boolean; value_status?: "verified" | "unverified" | "estimated" }[];
  method_version?: string;
};


// GET /p/{public_slug}: public passport page. Anyone can open it from the QR
// code; the hash and signature are checked on every render.
// Public pages stay in English by default (buyers abroad); ?lang=bn shows Bangla.
export default async function PassportPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const lang: Locale = (await searchParams).lang === "bn" ? "bn" : "en";
  const p = await getPublicPassport(slug);
  if (!p) notFound();
  const [v, summary] = await Promise.all([checkPassport(p), getPublicPassportText(slug)]);
  const pl = p.payload as Payload;
  const { t } = await getT("passport", lang);
  const { t: tc } = await getT("common", lang);
  const shares = sourceShares(pl.data_quality);
  // Each figure can be expanded to see where it came from (payload v2).
  const Source = ({ x }: { x: Figure }) => {
    const p = prov(x);
    if (!p?.source_type) return null;
    return (
      <details className="source">
        <summary>{t(`source_types.${p.source_type}`)}</summary>
        <dl>
          <dt>{t("confidence")}</dt><dd>{pct(p.confidence)}</dd>
          <dt>{t("source_ref")}</dt><dd className="mono">{p.source_ref}</dd>
          {p.factor_id && (<><dt>{t("factor")}</dt><dd className="mono">{p.factor_id}</dd></>)}
        </dl>
      </details>
    );
  };
  const loc = intlLocale(lang);
  const n = (x: number | undefined, d = 0) =>
    x == null ? "-" : new Intl.NumberFormat(loc, { maximumFractionDigits: d, minimumFractionDigits: d }).format(x);
  const pct = (x: number | undefined) => (x == null ? "-" : new Intl.NumberFormat(loc, { style: "percent", maximumFractionDigits: 1 }).format(x));
  const day = (x: string | null | undefined) =>
    x ? new Intl.DateTimeFormat(loc, { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Dhaka" }).format(new Date(x)) : "-";

  return (
    <main className="wrap" lang={lang}>
      <p className="lang-toggle">
        <a href={lang === "bn" ? `/p/${p.public_slug}` : `/p/${p.public_slug}?lang=bn`} lang={lang === "bn" ? "en" : "bn"}>
          {t("language_toggle")}
        </a>
      </p>
      {p.status === "superseded" && (
        <div className="banner" role="status">
          {t("superseded", { date: day(p.superseded_at), reason: p.superseded_reason ? ` (${p.superseded_reason})` : "" })}{" "}
          {p.latest_slug ? <a href={`/p/${p.latest_slug}${lang === "bn" ? "?lang=bn" : ""}`}>{t("see_latest")}</a> : null}
        </div>
      )}

      <header className="head">
        <div>
          <p className="eyebrow">{t("eyebrow", { version: n(p.version) })}</p>
          <h1>{pl.order?.product ?? t("order")}</h1>
          <p className="muted">
            {pl.order?.po_number} · {pl.factory?.name}, {pl.factory?.city} {pl.factory?.country}
            {pl.factory?.mib_id ? ` · MIB ${pl.factory.mib_id}` : ""}
          </p>
        </div>
        <div className={v.verified ? "badge ok" : "badge bad"} aria-live="polite">
          {v.verified ? t("verified") : t("not_verified")}
        </div>
      </header>

      {!v.verified && <p className="bad-text">{t("do_not_rely", { reason: v.hashMatches ? t("reason_signature") : t("reason_hash") })}</p>}

      <section className="stats">
        <div>
          <span className="big">{n(val(pl.emissions?.kg_co2e_per_piece) ?? undefined, 3)}</span>
          <span className="muted">{t("per_piece")}</span>
          <Source x={pl.emissions?.kg_co2e_per_piece} />
        </div>
        <div>
          <span className="big">{n(val(pl.emissions?.kg_co2e_total) ?? undefined)}</span>
          <span className="muted">{t("for_pieces", { pieces: n(pl.order?.pieces) })}</span>
          <Source x={pl.emissions?.kg_co2e_total} />
        </div>
        <div>
          <span className="big">{n(pl.data_quality?.score)}/{n(100)}</span>
          <span className="muted">{t("data_quality")}</span>
        </div>
      </section>

      {summary && v.verified && (
        <section aria-label={t("summary_title")}>
          <h2>{t("summary_title")}</h2>
          <p>{lang === "bn" ? summary.summary_bn : summary.summary_en}</p>
          {lang === "en" && summary.points.length > 0 && (
            <ul className="small">{summary.points.map((x) => <li key={x.source_ref + x.text}>{x.text}</li>)}</ul>
          )}
          <p className="note small">{t("summary_note")}</p>
        </section>
      )}

      <section aria-label={t("where_from")}>
        <h2>{t("where_from")}</h2>
        <ul className="shares">
          {SOURCE_TYPES.map((s) => (
            <li key={s} className={`share share-${s}`}>
              <span className="share-label">{t(`source_types.${s}`)}</span>
              <span className="share-value">{pct(shares[s])}</span>
            </li>
          ))}
        </ul>
        {(pl.warnings ?? []).filter((w) => typeof w === "object" && ["bill_only", "contains_simulated_data", "unverified_emission_factor", "estimated_emission_factor"].includes(w.code))
          .map((w) => typeof w === "object" && <p key={w.code} className="note small">{t(`notes.${w.code}`)}</p>)}
      </section>

      <section>
        <h2>{t("energy_by_source")}</h2>
        <table>
          <thead>
            <tr><th>{t("source")}</th><th className="num">{t("energy")}</th><th className="num">{t("kg_co2e")}</th></tr>
          </thead>
          <tbody>
            {(pl.energy_by_source ?? []).map((s) => (
              <tr key={s.energy_source}>
                <td>{tc(`sources.${s.energy_source}`)}</td>
                <td className="num">{n(val(s.energy) ?? undefined)} {tc(`units.${s.unit}`)}<Source x={s.energy} /></td>
                <td className="num">{n(val(s.kg_co2e) ?? undefined)}<Source x={s.kg_co2e} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">
          {t("period_note", {
            start: day(pl.period?.start), end: day(pl.period?.end), metered: pct(shares.measured),
            filled: pct(shares.estimated), estimated: pct(shares.bill), method: pl.method_version,
          })}
        </p>
      </section>

      <section>
        <h2>{t("emission_factors")}</h2>
        <ul className="small">
          {(pl.emission_factors ?? []).map((f) => (
            <li key={f.energy_source + f.country}>
              {tc(`sources.${f.energy_source}`)} ({f.country}): {n(f.kg_co2e_per_unit, 2)} {tc("units.kg_co2e")}/{tc(`units.${f.unit}`)}
              {" "}({t(`factor_status.${f.value_status ?? (f.verified ? "verified" : "unverified")}`)}). {f.source_name}
            </li>
          ))}
        </ul>
      </section>

      <section className="verify">
        <h2>{t("check_yourself")}</h2>
        <dl className="small">
          <dt>{t("sha_published")}</dt><dd className="mono">{p.sha256}</dd>
          <dt>{t("sha_recomputed")}</dt><dd className="mono">{v.computedSha256 || "-"}</dd>
          <dt>{t("signature", { key: p.key_id })}</dt><dd className="mono">{p.signature}</dd>
          <dt>{t("published")}</dt><dd>{p.published_at}</dd>
        </dl>
        <p className="small">
          <a href={`/p/${p.public_slug}/payload.json`}>{t("signed_payload")}</a> · <a href="/.well-known/greenthread-key">{t("public_key")}</a>
        </p>
        <p className="small">{t("download_note")}</p>
      </section>
    </main>
  );
}
