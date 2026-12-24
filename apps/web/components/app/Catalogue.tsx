"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, EmptyState, ProvenanceBadge, Skeleton, SkeletonGroup, useToast } from "@/components/ui";
import { api, useApi, useErrorText } from "@/lib/api-client";
import type { SourceType } from "@/lib/figure";
import { useFormat } from "@/lib/format";
import { LoadError } from "./Status";

type Product = {
  id: string; product: string | null; factory: string | null; city: string | null; country: string | null;
  kg_co2e_per_piece: number | null; source: SourceType; verified: boolean; published_at: string; verify_url: string; report_pdf: string;
};
type Page = { data: Product[]; next_cursor: string | null };
const URL_ = "/api/v1/catalogue?limit=12";

/** What every buyer sees: the products factories chose to list, each with its signed passport. */
export function Catalogue() {
  const { t } = useTranslation("common");
  const f = useFormat();
  const toast = useToast();
  const errorText = useErrorText();
  const first = useApi<Page>(URL_);
  const [more, setMore] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = [...(first.data?.data ?? []), ...(more?.data ?? [])];
  const next = more ? more.next_cursor : first.data?.next_cursor;
  const link = "inline-flex min-h-10 items-center rounded-card border border-line bg-surface px-3 text-sm font-medium text-heading-2 hover:border-brand-500 hover:bg-tint-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

  async function loadMore() {
    setBusy(true);
    try {
      const p = await api<Page>(`${URL_}&cursor=${encodeURIComponent(next!)}`);
      setMore({ data: [...(more?.data ?? []), ...p.data], next_cursor: p.next_cursor });
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={t("catalogue.title")} className="space-y-3">
      <h1 className="font-display text-h2 font-medium text-heading">{t("catalogue.title")}</h1>
      <p className="max-w-2xl text-sm text-muted">{t("catalogue.help")}</p>
      {first.error ? <LoadError error={first.error} onRetry={first.reload} />
        : first.loading ? <SkeletonGroup><Skeleton className="h-40 w-full rounded-card" /></SkeletonGroup>
        : !rows.length ? <EmptyState title={t("catalogue.none")} body={t("catalogue.none_body")} />
        : (
          <ul className="grid gap-4 md:grid-cols-2">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-col rounded-card border border-line bg-surface p-5">
                <p className="ledger text-subtle">{r.factory}</p>
                <h2 className="mt-1 break-words font-semibold text-heading">{r.product}</h2>
                <p className="text-sm text-muted">{[r.city, r.country].filter(Boolean).join(", ")}</p>
                {r.kg_co2e_per_piece != null && (
                  <p className="mt-3 font-display text-h3 font-medium tabular-nums text-fg">{f.num(r.kg_co2e_per_piece, 3)} <span className="font-sans text-sm font-normal text-subtle">{t("shared.per_piece")}</span></p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Badge tone={r.verified ? "verified" : "neutral"}>{t(r.verified ? "catalogue.verified" : "catalogue.unverified")}</Badge>
                  <ProvenanceBadge source={r.source} />
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <a className={link} href={r.verify_url} aria-label={`${t("shared.open")}: ${r.product}`}>{t("shared.open")}</a>
                  <a className={link} href={r.report_pdf} aria-label={`${t("shared.pdf")}: ${r.product}`}>{t("shared.pdf")}</a>
                </div>
              </li>
            ))}
          </ul>
        )}
      {next && <Button variant="secondary" loading={busy} disabled={busy} onClick={loadMore}>{t("shared.more")}</Button>}
    </section>
  );
}
