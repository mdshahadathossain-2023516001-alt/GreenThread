"use client";

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Dialog } from "@/components/ui";
import { Field } from "@/components/ui/Field";
import { FIELD, FIELD_BORDER } from "@/components/ui/styles";
import { useFormat } from "@/lib/format";
import { useStaggerList } from "@/lib/motion/hooks";

export type Rec = { id: string; type: string; title: string; saving_bdt: number | null; saving_kg_co2e: number | null; confidence: number | null; rank: number | null };

/** Ranked fixes with their yearly saving, each closable from the dashboard: "Mark
 *  done", or "Reject…" with a reason (the API asks for one). The page does the
 *  calls (onDone, onReject); `busy` is the id being saved. New rows stagger in. */
export function RecommendationList({ items, canAct, busy, onDone, onReject }: {
  items: Rec[]; canAct: boolean; busy: string | null;
  onDone: (id: string) => void; onReject: (id: string, reason: string) => Promise<boolean>;
}) {
  const { t } = useTranslation("dashboard");
  const f = useFormat();
  const list = useRef<HTMLOListElement>(null);
  const [rejecting, setRejecting] = useState<Rec | null>(null);
  const [reason, setReason] = useState("");
  useStaggerList(list, ":scope > li", [items.map((r) => r.id).join()]);

  async function confirmReject() {
    if (!rejecting) return;
    if (await onReject(rejecting.id, reason.trim())) {
      setRejecting(null);
      setReason("");
    }
  }

  return (
    <>
      <ol ref={list} className="divide-y divide-ink-100">
        {items.map((r, i) => (
          <li key={r.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 gap-3">
              <span className="pt-0.5 font-ledger text-xs text-ink-500">{String(i + 1).padStart(2, "0")}</span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink-900">{t(`rec_titles.${r.type}`, { defaultValue: r.title })}</p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-600">
                  <span className="font-ledger tabular-nums">{f.num(r.saving_bdt)}</span> {t("bdt_per_year")}
                  {r.saving_kg_co2e != null && <Badge tone="good">{t("fixes.saving_kg", { value: f.num(r.saving_kg_co2e) })}</Badge>}
                </p>
              </div>
            </div>
            {canAct && (
              <div className="flex shrink-0 gap-2 pl-7 sm:pl-0">
                <Button variant="secondary" onClick={() => onDone(r.id)} loading={busy === r.id} disabled={!!busy}>{t("fixes.mark_done")}</Button>
                <Button variant="ghost" onClick={() => { setRejecting(r); setReason(""); }} disabled={!!busy}>{t("fixes.reject")}</Button>
              </div>
            )}
          </li>
        ))}
      </ol>
      <Dialog open={!!rejecting} onClose={() => setRejecting(null)} title={t("fixes.reject_title")}
        description={rejecting ? `${t(`rec_titles.${rejecting.type}`, { defaultValue: rejecting.title })}. ${t("fixes.reject_body")}` : undefined}
        actions={<>
          <Button variant="secondary" onClick={() => setRejecting(null)} disabled={!!busy}>{t("common:dialog.cancel")}</Button>
          <Button variant="danger" onClick={confirmReject} loading={!!rejecting && busy === rejecting.id} disabled={reason.trim().length < 3}>{t("fixes.reject_confirm")}</Button>
        </>}>
        <Field label={t("fixes.reason")}>
          {({ id, describedBy }) => (
            <textarea id={id} aria-describedby={describedBy} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus
              className={`${FIELD} ${FIELD_BORDER.normal}`} />
          )}
        </Field>
      </Dialog>
    </>
  );
}
