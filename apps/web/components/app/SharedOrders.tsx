"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, EmptyState, Skeleton, SkeletonGroup, useToast } from "@/components/ui";
import { api, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { LoadError } from "./Status";

type Shared = {
  order: { id: string; po_number?: string; product?: string; pieces?: number };
  factory: string | null;
  passport: { kg_co2e_per_piece: number | null; verify_url: string; report_pdf: string; report_json: string } | null;
};
type Page = { data: Shared[]; next_cursor: string | null };
const URL_ = "/api/v1/buyer/orders";

/** What a buyer sees: every order a factory shared with this account's email. */
export function SharedOrders({ email }: { email: string }) {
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
      const p = await api<Page>(`${URL_}?cursor=${encodeURIComponent(next!)}`);
      setMore({ data: [...(more?.data ?? []), ...p.data], next_cursor: p.next_cursor });
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={t("shared.title")} className="space-y-3">
      <h2 className="font-display text-h3 font-medium text-heading">{t("shared.title")}</h2>
      {first.error ? <LoadError error={first.error} onRetry={first.reload} />
        : first.loading ? <SkeletonGroup><Skeleton className="h-40 w-full rounded-card" /></SkeletonGroup>
        : !rows.length ? <EmptyState title={t("shared.none")} body={t("shared.none_body", { email })} />
        : (
          <ul className="grid gap-4 md:grid-cols-2">
            {rows.map((r) => (
              <li key={r.order.id} className="flex flex-col rounded-card border border-line bg-surface p-5">
                {r.factory && <p className="ledger text-subtle">{r.factory}</p>}
                <h3 className="mt-1 break-words font-semibold text-heading">{r.order.product}</h3>
                <p className="text-sm text-muted">{t("shared.po", { po: r.order.po_number, pieces: f.num(r.order.pieces ?? 0) })}</p>
                {r.passport ? (
                  <>
                    {r.passport.kg_co2e_per_piece != null && (
                      <p className="mt-3 font-display text-h3 font-medium tabular-nums text-fg">{f.num(r.passport.kg_co2e_per_piece, 3)} <span className="font-sans text-sm font-normal text-subtle">{t("shared.per_piece")}</span></p>
                    )}
                    <div className="mt-4 flex flex-wrap gap-2">
                      <a className={link} href={r.passport.verify_url}>{t("shared.open")}</a>
                      <a className={link} href={r.passport.report_pdf}>{t("shared.pdf")}</a>
                      <a className={link} href={r.passport.report_json}>{t("shared.json")}</a>
                    </div>
                  </>
                ) : <p className="mt-3 text-sm text-fg-3">{t("shared.waiting")}</p>}
              </li>
            ))}
          </ul>
        )}
      {next && <Button variant="secondary" loading={busy} disabled={busy} onClick={loadMore}>{t("shared.more")}</Button>}
    </section>
  );
}
