"use client";

import { useParams } from "next/navigation";
import { useTranslation } from "react-i18next";
import { OrderFootprint, type FootprintRow } from "@/components/charts/OrderFootprint";
import { PassportReview } from "@/components/app/PassportReview";
import { SOURCE_TYPES, type SourceType } from "@/lib/figure";
import { Loading, LoadError } from "@/components/app/Status";
import { Badge, Card, StatTile } from "@/components/ui";
import { useApi } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Footprint = {
  data: {
    order: { id: string; po_number: string; product: string; pieces: number };
    passport: { version: number; status: "draft" | "in_review" | "approved" | "rejected" | "published" | "superseded"; public_slug: string | null };
    source_shares: Record<SourceType, number>;
    totals: { kg_co2e_total?: number; kg_co2e_per_piece?: number };
    data_quality: { score?: number } | null;
    by_group_and_source: FootprintRow[];
    detailed: boolean;
  };
  units: { kg_co2e: string };
};

export default function OrderDetail() {
  const { t } = useTranslation("orders");
  const f = useFormat();
  const { oid } = useParams<{ oid: string }>();
  const fp = useApi<Footprint>(`/api/v1/orders/${oid}/footprint`);
  if (fp.loading) return <Loading />;
  if (fp.error) return <LoadError error={fp.error} onRetry={fp.reload} />;
  const d = fp.data!.data;
  const status = d.passport.status;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{d.order.po_number} · {d.order.product}</h2>
        <Badge tone={status === "published" || status === "approved" ? "good" : status === "rejected" ? "alert" : status === "superseded" ? "neutral" : "warn"}>
          {t(`status.${status}`)} · {t("version", { v: f.num(d.passport.version) })}
        </Badge>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t("per_piece")} value={f.num(d.totals.kg_co2e_per_piece, 3)} unit={t("common:units.kg_co2e")} />
        <StatTile label={t("total")} value={f.num(d.totals.kg_co2e_total)} unit={t("common:units.kg_co2e")} />
        <StatTile label={t("pieces")} value={f.num(d.order.pieces)} />
        <StatTile label={t("data_quality")} value={f.num(d.data_quality?.score)} unit={`/ ${f.num(100)}`} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm" aria-label={t("sources_title")}>
        <span className="text-ink-600">{t("sources_title")}:</span>
        {SOURCE_TYPES.filter((s) => (d.source_shares?.[s] ?? 0) > 0).map((s) => (
          <Badge key={s} tone={s === "measured" ? "good" : s === "bill" ? "neutral" : "warn"}>
            {t(`source_types.${s}`)} {f.pct(d.source_shares[s])}
          </Badge>
        ))}
      </div>
      <PassportReview orderId={oid} onChange={fp.reload} />
      <Card>
        <OrderFootprint rows={d.by_group_and_source} unit={fp.data!.units.kg_co2e} />
        {!d.detailed && <p className="mt-2 text-xs text-ink-500">{t("summary_only")}</p>}
      </Card>
      <Card title={t("downloads")}>
        <div className="flex flex-wrap gap-2 text-sm">
          <a className="rounded-lg px-3 py-2 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50" href={`/api/v1/orders/${oid}/report.pdf`}>{t("report_pdf")}</a>
          <a className="rounded-lg px-3 py-2 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50" href={`/api/v1/orders/${oid}/report.json`}>{t("report_json")}</a>
          {d.passport.public_slug && (
            <a className="rounded-lg px-3 py-2 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50" href={`/p/${d.passport.public_slug}`}>{t("public_page")}</a>
          )}
        </div>
      </Card>
    </div>
  );
}
