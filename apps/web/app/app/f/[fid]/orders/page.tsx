"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { useFactory } from "@/components/app/FactoryContext";
import { Loading, LoadError } from "@/components/app/Status";
import { Card, DataTable, EmptyState } from "@/components/ui";
import { useApi } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Order = { id: string; po_number: string; product: string; pieces: number; start_date: string; end_date: string };

export default function Orders() {
  const { t } = useTranslation("orders");
  const f = useFormat();
  const factory = useFactory();
  const o = useApi<{ data: Order[] }>(factory.canOrders ? `/api/v1/factories/${factory.id}/orders?limit=100` : null);
  if (!factory.canOrders) return <EmptyState title={t("no_access")} />;
  return (
    <Card title={t("title")}>
      {o.error && <LoadError error={o.error} onRetry={o.reload} />}
      {o.loading ? <Loading /> : (
        <DataTable
          caption={t("title")}
          rows={o.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title={t("empty")} />}
          columns={[
            { key: "po", header: t("po_number"), render: (r) => <Link className="font-medium text-brand-800 underline" href={`/app/f/${factory.id}/orders/${r.id}`}>{r.po_number}</Link> },
            { key: "product", header: t("product"), render: (r) => r.product },
            { key: "pieces", header: t("pieces"), numeric: true, render: (r) => f.num(r.pieces) },
            { key: "period", header: t("period"), render: (r) => `${f.date(r.start_date)} – ${f.date(r.end_date)}` },
          ]}
        />
      )}
    </Card>
  );
}
