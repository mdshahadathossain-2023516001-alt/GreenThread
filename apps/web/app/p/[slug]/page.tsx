import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProvenanceBar } from "@/components/passport/ProvenanceBar";
import { VerifiedSeal } from "@/components/passport/VerifiedSeal";
import { ProvenanceTag } from "@/components/ui/ProvenanceTag";
import { intlLocale, type Locale } from "@/lib/i18n/config";
import { getT } from "@/lib/i18n/server";
import { SOURCE_TYPES, prov, sourceShares, val, weakest, type Figure, type SourceType } from "@/lib/figure";
import { checkPassport, getPublicPassport, getPublicPassportText } from "@/lib/public-passport";

export const revalidate = 60;

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ lang?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  return { title: `Carbon passport ${slug}`, robots: { index: false } };
}

type BreakdownRow = { bucket?: string; line_id?: string | null; line_name?: string; energy_source: string; unit: string; energy: Figure; kg_co2e: Figure };
type Payload = {
  order?: { po_number?: string; product?: string; pieces?: number };
  factory?: { name?: string; city?: string; country?: string; mib_id?: string };
  period?: { start?: string; end?: string };
  emissions?: { kg_co2e_total?: Figure; kg_co2e_per_piece?: Figure };
  energy_by_source?: { energy_source: string; unit: string; energy: Figure; kg_co2e: Figure }[];
  breakdown?: BreakdownRow[];
  data_quality?: { score?: number; shares?: Record<string, number>; metered_share?: number; filled_share?: number; estimated_share?: number };
  warnings?: (string | { code: string; note?: string })[];
  emission_factors?: { energy_source: string; country: string; kg_co2e_per_unit: number; unit: string; source_name: string;
                       verified?: boolean; value_status?: "verified" | "unverified" | "estimated" }[];
  method_version?: string;
};

/** Signed breakdown rows grouped by production line (shared loads last), for display.
 *  Each line keeps the weakest source type of its rows: a total is never stronger
 *  than its parts. */
function byLine(rows: BreakdownRow[]) {
  const lines = new Map<string, { key: string; name: string; shared: boolean; kg: number; kwh: number; types: Set<SourceType> }>();
  for (const r of rows) {
    const shared = r.bucket === "shared" || !r.line_id;
    const key = shared ? "shared" : r.line_id!;
    const l = lines.get(key) ?? { key, name: r.line_name ?? key, shared, kg: 0, kwh: 0, types: new Set<SourceType>() };
    l.kg += val(r.kg_co2e) ?? 0;
    if (r.unit === "kWh") l.kwh += val(r.energy) ?? 0;
    for (const f of [r.energy, r.kg_co2e]) { const s = prov(f)?.source_type; if (s) l.types.add(s); }
    lines.set(key, l);
  }
  return [...lines.values()]
    .map((l) => ({ ...l, source: l.types.size ? weakest({ measured: 1, bill: +l.types.has("bill"), estimated: +l.types.has("estimated"), simulated: +l.types.has("simulated") }) : null }))
    .sort((a, b) => (a.shared === b.shared ? b.kg - a.kg : a.shared ? 1 : -1));
}

// GET /p/{public_slug}: public passport page, mobile first. Anyone can open it from
// the QR code; the hash and signature are checked on every render. Public pages stay
// in English by default (buyers abroad); ?lang=bn shows Bangla. Server-rendered and
// readable with no script; two small islands animate the seal and the source bar.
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
  const loc = intlLocale(lang);
  const n = (x: number | null | undefined, d = 0) =>
    x == null ? "–" : new Intl.NumberFormat(loc, { maximumFractionDigits: d, minimumFractionDigits: d }).format(x);
  const pct = (x: number | undefined | null, d = 1) => (x == null ? "–" : new Intl.NumberFormat(loc, { style: "percent", maximumFractionDigits: d }).format(x));
  const day = (x: string | null | undefined) =>
    x ? new Intl.DateTimeFormat(loc, { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Dhaka" }).format(new Date(x)) : "–";
  const stamp = (x: string | null | undefined) =>
    x ? new Intl.DateTimeFormat(loc, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dhaka", timeZoneName: "short" }).format(new Date(x)) : "–";
  const typeLabel = (s: SourceType) => t(`source_types.${s}`);
  const tagLabel = (x: Figure) => {
    const pr = prov(x);
    if (!pr?.source_type) return null;
    return pr.source_type === "estimated" && pr.confidence != null
      ? t("source_estimated_confidence", { pct: pct(pr.confidence, 0) })
      : typeLabel(pr.source_type);
  };
  // A figure's provenance tag; opens to show where it came from (payload v2).
  const Source = ({ x }: { x: Figure }) => {
    const pr = prov(x);
    const label = tagLabel(x);
    if (!pr?.source_type || !label) return null;
    return (
      <details className="group mt-1 text-left">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus [&::-webkit-details-marker]:hidden">
          <ProvenanceTag source={pr.source_type} label={label} />
          <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 text-subtle transition-transform group-open:rotate-180">
            <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </summary>
        <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 rounded-card border border-line bg-canvas p-2 text-xs font-normal text-fg-3">
          <dt className="text-subtle">{t("confidence")}</dt><dd>{pct(pr.confidence)}</dd>
          <dt className="text-subtle">{t("source_ref")}</dt><dd className="break-all font-ledger">{pr.source_ref}</dd>
          {pr.factor_id && (<><dt className="text-subtle">{t("factor")}</dt><dd className="break-all font-ledger">{pr.factor_id}</dd></>)}
        </dl>
      </details>
    );
  };
  const perPiece = pl.emissions?.kg_co2e_per_piece;
  const lines = byLine(pl.breakdown ?? []);
  const notes = (pl.warnings ?? []).filter((w): w is { code: string } => typeof w === "object" && ["bill_only", "contains_simulated_data", "unverified_emission_factor", "estimated_emission_factor"].includes(w.code));
  const h2 = "text-h3 font-semibold text-fg";
  const th = "px-3 py-2 text-left text-xs font-medium text-muted";
  const td = "px-3 py-2.5 align-top";

  return (
    <main lang={lang} className="min-h-dvh bg-canvas text-fg">
      {/* Header: ink surface with the woven grid */}
      <header className="woven bg-brand-900 text-white">
        <div className="mx-auto max-w-3xl px-4 pb-8 pt-4 sm:px-6 sm:pb-10">
          <p className="mb-6 text-right text-sm">
            <a href={lang === "bn" ? `/p/${p.public_slug}` : `/p/${p.public_slug}?lang=bn`} lang={lang === "bn" ? "en" : "bn"}
              className="rounded-card px-2 py-1 text-brand-100 underline-offset-4 hover:text-white hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
              {t("language_toggle")}
            </a>
          </p>
          {p.status === "superseded" && (
            <div role="status" className="mb-6 rounded-card border border-dashed border-brand-200 bg-brand-800 px-4 py-3 text-sm text-brand-50">
              {t("superseded", { date: day(p.superseded_at), reason: p.superseded_reason ? ` (${p.superseded_reason})` : "" })}{" "}
              {p.latest_slug ? <a className="font-medium text-white underline" href={`/p/${p.latest_slug}${lang === "bn" ? "?lang=bn" : ""}`}>{t("see_latest")}</a> : null}
            </div>
          )}
          <p className="ledger text-brand-100">{t("eyebrow", { version: n(p.version) })}{pl.order?.po_number ? ` · ${pl.order.po_number}` : ""}</p>
          <div className="mt-2 flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <h1 className="font-display text-h1 font-medium text-white">{pl.order?.product ?? t("order")}</h1>
              <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-sm">
                <dt className="text-brand-100">{t("factory")}</dt>
                <dd className="text-white">{[pl.factory?.name, [pl.factory?.city, pl.factory?.country].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
                  {pl.factory?.mib_id ? <span className="ml-1 font-ledger text-xs text-brand-100">MIB {pl.factory.mib_id}</span> : null}</dd>
                <dt className="text-brand-100">{t("period")}</dt>
                <dd className="text-white">{day(pl.period?.start)} – {day(pl.period?.end)}</dd>
              </dl>
            </div>
            <div className="shrink-0">
              <VerifiedSeal verified={v.verified} title={v.verified ? t("seal_verified") : t("seal_not_verified")}
                detail={v.verified ? t("seal_signed_by", { key: p.key_id }) : undefined} />
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-3xl space-y-10 px-4 py-8 sm:px-6">
        {!v.verified && (
          <p role="alert" className="rounded-card border border-edge-alert bg-tint-alert px-4 py-3 font-medium text-on-alert">
            {t("do_not_rely", { reason: v.hashMatches ? t("reason_signature") : t("reason_hash") })}
          </p>
        )}

        {/* Headline figure */}
        <section aria-label={t("per_piece")} className="grid gap-6 sm:grid-cols-[1fr_auto] sm:items-end">
          <div>
            <p className="font-display text-display font-medium tabular-nums text-heading">{n(val(perPiece), 3)}</p>
            <p className="mt-1 text-base text-fg-3">{t("per_piece")}</p>
            <Source x={perPiece} />
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:min-w-64">
            <div className="rounded-card border border-line bg-surface p-3">
              <dt className="text-xs text-muted">{t("for_pieces", { pieces: n(pl.order?.pieces) })}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">{n(val(pl.emissions?.kg_co2e_total))}</dd>
            </div>
            <div className="rounded-card border border-line bg-surface p-3">
              <dt className="text-xs text-muted">{t("data_quality")}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">{n(pl.data_quality?.score)}<span className="text-sm font-normal text-subtle"> / {n(100)}</span></dd>
            </div>
          </dl>
        </section>

        {/* Where the figures come from */}
        <section aria-labelledby="where-from" className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="where-from" className={h2}>{t("where_from")}</h2>
            <p className="flex items-center gap-2 text-xs text-muted">{t("weakest_source")}
              <ProvenanceTag source={weakest(shares)} label={typeLabel(weakest(shares))} /></p>
          </div>
          <ProvenanceBar shares={shares} caption={t("share_caption")}
            labels={Object.fromEntries(SOURCE_TYPES.map((s) => [s, typeLabel(s)])) as Record<SourceType, string>}
            values={Object.fromEntries(SOURCE_TYPES.map((s) => [s, pct(shares[s])])) as Record<SourceType, string>} />
          {notes.map((w) => (
            <p key={w.code} className="rounded-card border border-dashed border-line-strong bg-surface px-4 py-3 text-sm text-fg-3">{t(`notes.${w.code}`)}</p>
          ))}
        </section>

        {summary && v.verified && (
          <section aria-labelledby="summary" className="space-y-3">
            <h2 id="summary" className={h2}>{t("summary_title")}</h2>
            <p className="text-fg-2">{lang === "bn" ? summary.summary_bn : summary.summary_en}</p>
            {lang === "en" && summary.points.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-sm text-fg-3">{summary.points.map((x) => <li key={x.source_ref + x.text}>{x.text}</li>)}</ul>
            )}
            <p className="text-xs text-subtle">{t("summary_note")}</p>
          </section>
        )}

        {/* Breakdown: by energy source, then by production line */}
        <section aria-labelledby="by-source" className="space-y-3">
          <h2 id="by-source" className={h2}>{t("energy_by_source")}</h2>
          {/* phones: one block per source, energy and kg side by side */}
          <ul className="divide-y divide-line-soft rounded-card border border-line bg-surface sm:hidden">
            {(pl.energy_by_source ?? []).map((s) => (
              <li key={s.energy_source} className="p-3">
                <p className="font-medium">{tc(`sources.${s.energy_source}`)}</p>
                <dl className="mt-2 grid grid-cols-2 gap-3 text-sm">
                  <div className="min-w-0"><dt className="text-xs text-muted">{t("energy")}</dt>
                    <dd><span className="font-ledger tabular-nums">{n(val(s.energy))}</span> <span className="text-subtle">{tc(`units.${s.unit}`)}</span><Source x={s.energy} /></dd></div>
                  <div className="min-w-0"><dt className="text-xs text-muted">{t("kg_co2e")}</dt>
                    <dd><span className="font-ledger tabular-nums">{n(val(s.kg_co2e))}</span><Source x={s.kg_co2e} /></dd></div>
                </dl>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-card border border-line bg-surface sm:block">
            <table className="w-full border-collapse text-sm">
              <thead><tr className="border-b border-line"><th className={th}>{t("source")}</th><th className={`${th} text-right`}>{t("energy")}</th><th className={`${th} text-right`}>{t("kg_co2e")}</th></tr></thead>
              <tbody>
                {(pl.energy_by_source ?? []).map((s) => (
                  <tr key={s.energy_source} className="border-b border-line-soft last:border-0">
                    <td className={td}>{tc(`sources.${s.energy_source}`)}</td>
                    <td className={`${td} text-right`}><span className="font-ledger tabular-nums">{n(val(s.energy))}</span> <span className="text-subtle">{tc(`units.${s.unit}`)}</span><div className="flex justify-end"><Source x={s.energy} /></div></td>
                    <td className={`${td} text-right`}><span className="font-ledger tabular-nums">{n(val(s.kg_co2e))}</span><div className="flex justify-end"><Source x={s.kg_co2e} /></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-subtle">
            {t("period_note", {
              start: day(pl.period?.start), end: day(pl.period?.end), metered: pct(shares.measured),
              filled: pct(shares.estimated), estimated: pct(shares.bill), method: pl.method_version,
            })}
          </p>
        </section>

        {lines.length > 0 && (
          <section aria-labelledby="by-line" className="space-y-3">
            <h2 id="by-line" className={h2}>{t("by_line")}</h2>
            <div className="overflow-x-auto rounded-card border border-line bg-surface">
              <table className="w-full border-collapse text-sm">
                <thead><tr className="border-b border-line"><th className={th}>{t("line")}</th><th className={`${th} text-right`}>{t("electricity_kwh")}</th><th className={`${th} text-right`}>{t("kg_co2e")}</th></tr></thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.key} className="border-b border-line-soft last:border-0">
                      <td className={td}>{l.shared ? t("shared_loads") : l.name}
                        {l.source && <div className="mt-1"><ProvenanceTag source={l.source} label={typeLabel(l.source)} /></div>}</td>
                      <td className={`${td} text-right font-ledger tabular-nums`}>{n(l.kwh)}</td>
                      <td className={`${td} text-right font-ledger tabular-nums`}>{n(l.kg)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section aria-labelledby="factors" className="space-y-3">
          <h2 id="factors" className={h2}>{t("emission_factors")}</h2>
          <ul className="space-y-1 text-sm text-fg-3">
            {(pl.emission_factors ?? []).map((f) => (
              <li key={f.energy_source + f.country}>
                <span className="font-medium text-fg">{tc(`sources.${f.energy_source}`)}</span> ({f.country}):{" "}
                <span className="font-ledger tabular-nums">{n(f.kg_co2e_per_unit, 2)}</span> {tc("units.kg_co2e")}/{tc(`units.${f.unit}`)}
                {" "}({t(`factor_status.${f.value_status ?? (f.verified ? "verified" : "unverified")}`)}). {f.source_name}
              </li>
            ))}
          </ul>
        </section>

        {/* Verification: everything a buyer needs to check it without trusting this site */}
        <section aria-labelledby="verify" className="space-y-4 border-t border-line pt-8">
          <h2 id="verify" className={h2}>{t("check_yourself")}</h2>
          <dl className="grid gap-x-4 gap-y-3 text-sm sm:grid-cols-[max-content_1fr]">
            <dt className="text-muted">{t("sha_published")}</dt>
            <dd className="break-all font-ledger text-xs">{p.sha256}</dd>
            <dt className="text-muted">{t("sha_recomputed")}</dt>
            <dd className="text-xs"><span className="break-all font-ledger">{v.computedSha256 || "–"}</span>
              <span className={`mt-1 block font-medium ${v.hashMatches ? "text-link" : "text-on-alert"}`}>{v.hashMatches ? `✓ ${t("hash_matches")}` : `✕ ${t("hash_differs")}`}</span></dd>
            <dt className="text-muted">{t("signature", { key: p.key_id })}</dt>
            <dd className="break-all font-ledger text-xs">{p.signature}</dd>
            <dt className="text-muted">{t("published")}</dt>
            <dd>{stamp(p.published_at)}</dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            <a href={`/p/${p.public_slug}/payload.json`} className="inline-flex min-h-10 items-center rounded-card bg-brand-700 px-4 text-sm font-medium text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">{t("download_json")}</a>
            <a href="/.well-known/greenthread-key" className="inline-flex min-h-10 items-center rounded-card border border-line bg-surface px-4 text-sm font-medium text-heading-2 hover:border-brand-500 hover:bg-tint-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">{t("public_key")}</a>
          </div>
          <div className="rounded-card border border-line bg-surface p-4">
            <h3 className="text-sm font-semibold">{t("how_to_verify")}</h3>
            <p className="mt-1 text-sm text-fg-3">{t("download_note")}</p>
          </div>
        </section>
      </div>
    </main>
  );
}
