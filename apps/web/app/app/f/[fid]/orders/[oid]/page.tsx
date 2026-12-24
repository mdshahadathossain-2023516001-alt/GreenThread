"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OrderFootprint, type FootprintRow } from "@/components/charts/OrderFootprint";
import { AllocationEditor } from "@/components/app/AllocationEditor";
import { useFactory } from "@/components/app/FactoryContext";
import { ListProduct } from "@/components/app/ListProduct";
import { PassportReview } from "@/components/app/PassportReview";
import { ShareOrder } from "@/components/app/ShareOrder";
import { LoadError } from "@/components/app/Status";
import { AnimatedNumber } from "@/components/motion/AnimatedNumber";
import { Card, EmptyState, ProvenanceBadge, Skeleton, SkeletonGroup, StatTile } from "@/components/ui";
import { SOURCE_TYPES, type SourceType } from "@/lib/figure";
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

/** Each line's (and shared loads') kg CO2e and share of the order's footprint. */
function byLine(rows: FootprintRow[]) {
  const m = new Map<string, { group: string; shared: boolean; kg: number }>();
  for (const r of rows) {
    const k = r.bucket === "shared" ? "__shared" : r.group;
    const v = m.get(k) ?? { group: r.group, shared: r.bucket === "shared", kg: 0 };
    v.kg += r.kg_co2e ?? 0;
    m.set(k, v);
  }
  const all = [...m.values()].sort((a, b) => (a.shared === b.shared ? b.kg - a.kg : a.shared ? 1 : -1));
  const total = all.reduce((s, x) => s + x.kg, 0) || 1;
  return all.map((x) => ({ ...x, share: x.kg / total }));
}

export default function OrderDetail() {
  const { t } = useTranslation("orders");
  const f = useFormat();
  const { oid } = useParams<{ oid: string }>();
  const factory = useFactory();
  const fp = useApi<Footprint>(`/api/v1/orders/${oid}/footprint`);
  // the order's own dates and names, for the allocation defaults (existing orders list)
  const orders = useApi<{ data: { id: string; po_number: string; product: string; start_date: string; end_date: string }[] }>(
    factory.canOrders ? `/api/v1/factories/${factory.id}/orders?limit=100` : null);
  const order = orders.data?.data.find((o) => o.id === oid);
  const [rev, setRev] = useState(0);
  const saved = () => { fp.reload(); setRev((n) => n + 1); };
  if (fp.loading) {
    return (
      <SkeletonGroup className="space-y-6">
        <Skeleton className="h-8 w-2/3" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full rounded-card" />)}</div>
        <div className="grid gap-6 lg:grid-cols-2"><Skeleton className="h-80 w-full rounded-card" /><Skeleton className="h-80 w-full rounded-card" /></div>
      </SkeletonGroup>
    );
  }
  // no passport yet: this is where an order's allocations are first set
  if (fp.error?.code === "no_passport") {
    return (
      <div className="space-y-6">
        {order && (
          <div>
            <p className="ledger text-subtle">{t("order_ledger")} · {order.po_number}</p>
            <h2 className="font-display text-h2 font-medium text-heading">{order.product}</h2>
          </div>
        )}
        <EmptyState title={t("alloc.none_yet")} body={t("alloc.none_yet_body")}
          action={<AllocationEditor orderId={oid} defaultStart={order?.start_date} defaultEnd={order?.end_date} onSaved={saved} variant="primary" />} />
      </div>
    );
  }
  if (fp.error) return <LoadError error={fp.error} onRetry={fp.reload} />;
  const d = fp.data!.data;
  const lines = byLine(d.by_group_and_source);
  const link = "inline-flex min-h-10 items-center rounded-card border border-line bg-surface px-3 text-sm font-medium text-heading-2 hover:border-brand-500 hover:bg-tint-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";
  return (
    <div className="space-y-6">
      <div>
        <p className="ledger text-subtle">{t("order_ledger")} · {d.order.po_number}</p>
        <h2 className="font-display text-h2 font-medium text-heading">{d.order.product}</h2>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t("per_piece")} unit={t("common:units.kg_co2e")} value={<AnimatedNumber value={d.totals.kg_co2e_per_piece} format={(v) => f.num(v, 3)} />} />
        <StatTile label={t("total")} unit={t("common:units.kg_co2e")} value={<AnimatedNumber value={d.totals.kg_co2e_total} format={(v) => f.num(v)} />} />
        <StatTile label={t("pieces")} value={<AnimatedNumber value={d.order.pieces} format={(v) => f.num(v)} />} />
        <StatTile label={t("data_quality")} unit={`/ ${f.num(100)}`} value={<AnimatedNumber value={d.data_quality?.score} format={(v) => f.num(v)} />} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
        {/* Allocation: where this order's footprint comes from, line by line */}
        <div className="space-y-6">
          <Card title={t("allocation")} ledger={t("footprint_breakdown")}
            actions={<AllocationEditor orderId={oid} defaultStart={order?.start_date} defaultEnd={order?.end_date} onSaved={saved} />}>
            <p className="-mt-1 mb-4 text-sm text-muted">{t("allocation_note")}</p>
            <ul className="space-y-3">
              {lines.map((l) => (
                <li key={l.group + l.shared}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="min-w-0 text-fg">{l.shared ? t("shared_loads") : l.group}</span>
                    <span className="shrink-0 font-ledger tabular-nums text-fg-3">{f.num(l.kg)} <span className="text-subtle">{t("common:units.kg_co2e")}</span> · {f.pct(l.share, 0)}</span>
                  </div>
                  <div aria-hidden="true" className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-sunken">
                    <span className={`block h-full rounded-full ${l.shared ? "bg-ink-400" : "bg-brand-500"}`} style={{ width: `${l.share * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <OrderFootprint rows={d.by_group_and_source} unit={fp.data!.units.kg_co2e} />
            {!d.detailed && <p className="mt-2 text-xs text-subtle">{t("summary_only")}</p>}
          </Card>
        </div>

        {/* Passport: review, approval, the publish moment and the reports */}
        <div className="space-y-6">
          <PassportReview key={rev} orderId={oid} onChange={fp.reload} />
          {factory.has("factory_admin") || factory.has("merchandiser") || factory.has("auditor") ? (
            <>
              <ListProduct orderId={oid} published={d.passport.status === "published"} />
              <ShareOrder orderId={oid} published={!!d.passport.public_slug} />
            </>
          ) : null}
          <Card title={t("sources_title")}>
            <div className="flex flex-wrap gap-2">
              {SOURCE_TYPES.filter((s) => (d.source_shares?.[s] ?? 0) > 0).map((s) => (
                <span key={s} className="inline-flex items-center gap-1.5">
                  <ProvenanceBadge source={s} />
                  <span className="font-ledger text-xs tabular-nums text-fg-3">{f.pct(d.source_shares[s])}</span>
                </span>
              ))}
            </div>
          </Card>
          <Card title={t("downloads")}>
            <div className="flex flex-wrap gap-2">
              <a className={link} href={`/api/v1/orders/${oid}/report.pdf`}>{t("report_pdf")}</a>
              <a className={link} href={`/api/v1/orders/${oid}/report.json`}>{t("report_json")}</a>
              {d.passport.public_slug && <a className={link} href={`/p/${d.passport.public_slug}`}>{t("public_page")}</a>}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
