"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Card, Input, useToast } from "@/components/ui";
import { Field } from "@/components/ui/Field";
import { FIELD, FIELD_BORDER } from "@/components/ui/styles";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { useFactory } from "./FactoryContext";
import { PassportProgress } from "./PassportProgress";
import { PassportText } from "./PassportText";

type Flag = {
  id: string; rule: string; severity: "blocking" | "info"; message: string; details: Record<string, unknown>;
  cleared_at: string | null; clear_note: string | null;
};
type Version = {
  id: string; version: number; status: "draft" | "in_review" | "approved" | "rejected" | "published" | "superseded";
  submitted_at: string | null; approved_at: string | null; approval_comment: string | null; rejected_at: string | null;
  rejection_reason: string | null; published_at: string | null; public_slug: string | null; flags: Flag[];
};

/** Draft -> in review -> approved (compliance officer) -> published (signed). */
export function PassportReview({ orderId, onChange }: { orderId: string; onChange?: () => void }) {
  const { t, i18n } = useTranslation("orders");
  const f = useFormat();
  const factory = useFactory();
  const errorText = useErrorText();
  const toast = useToast();
  const res = useApi<{ data: Version[] }>(`/api/v1/orders/${orderId}/passports`);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<null | "submit" | "approve" | "reject" | "publish">(null);
  const [justPublished, setJustPublished] = useState<{ sha256: string } | null>(null);
  const open = res.data?.data.find((v) => ["draft", "in_review", "approved"].includes(v.status)) ?? res.data?.data[0];

  async function act<T>(which: NonNullable<typeof busy>, fn: () => Promise<T>, ok: string): Promise<T | null> {
    setBusy(which);
    try {
      const out = await fn();
      toast(ok, "saved");
      res.reload();
      onChange?.();
      return out;
    } catch (e) {
      toast(errorText(e), "error");
      return null;
    } finally {
      setBusy(null);
    }
  }

  if (!open) return null;
  const blocking = open.flags.filter((x) => x.severity === "blocking" && !x.cleared_at);
  const flagText = (x: Flag) => (i18n.language === "en" ? x.message : t(`flags.${x.rule}`, { defaultValue: x.message }));

  const submit = () => act("submit", () => send(`/api/v1/passports/${open.id}/submit`, "POST", {}), t("review.submitted"));
  const approve = () => act("approve", () => send(`/api/v1/passports/${open.id}/review`, "POST", {
    decision: "approve", comment: comment || undefined,
    cleared: blocking.map((x) => ({ flag_id: x.id, note: (notes[x.id] ?? "").trim() })),
  }), t("review.approved"));
  const reject = () => act("reject", () => send(`/api/v1/passports/${open.id}/review`, "POST", { decision: "reject", comment }), t("review.rejected"));
  // the signing response already carries the hash: keep it for the publish moment
  const publish = async () => {
    const out = await act("publish", () => send<{ sha256?: string }>(`/api/v1/orders/${orderId}/passports/${open.version}/publish`, "POST", {}), t("review.published"));
    if (out?.sha256) setJustPublished({ sha256: out.sha256 });
  };
  const notesComplete = blocking.every((x) => (notes[x.id] ?? "").trim().length >= 3);

  return (
    <>
      <Card title={t("review.title")} ledger={`${t("passport")} · ${t("version", { v: f.num(open.version) })}`}>
        <PassportProgress status={open.status} justPublished={justPublished} publicSlug={open.public_slug} />
        <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-600">
          {open.submitted_at && <span>{t("review.submitted_at", { when: f.dateTime(open.submitted_at) })}</span>}
          {open.approved_at && <span>{t("review.approved_at", { when: f.dateTime(open.approved_at) })}</span>}
        </div>
        {open.approval_comment && <p className="mt-2 text-sm text-ink-700">{t("review.comment")}: {open.approval_comment}</p>}
        {open.status === "rejected" && open.rejection_reason && (
          <p className="mt-2 rounded-card border border-alert-100 bg-alert-50 p-3 text-sm text-alert-700">{t("review.rejection_reason")}: {open.rejection_reason}</p>
        )}

        {open.flags.length > 0 && (
          <ul className="mt-4 space-y-2">
            {open.flags.map((x) => (
              <li key={x.id} className={`rounded-card border p-3 text-sm ${x.cleared_at || x.severity !== "blocking" ? "border-ink-200" : "border-dashed border-alert-500"}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={x.cleared_at ? "good" : x.severity === "blocking" ? "alert" : "neutral"}>
                    {x.cleared_at ? t("review.cleared") : x.severity === "blocking" ? t("review.must_clear") : t("review.info")}
                  </Badge>
                  <span className="min-w-0 text-ink-900">{flagText(x)}</span>
                </div>
                {x.clear_note && <p className="mt-1 text-ink-600">{t("review.note")}: {x.clear_note}</p>}
                {factory.isCompliance && open.status === "in_review" && x.severity === "blocking" && !x.cleared_at && (
                  <Input className="mt-2" label={t("review.clear_note")} value={notes[x.id] ?? ""}
                    onChange={(e) => setNotes((n) => ({ ...n, [x.id]: e.target.value }))} />
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 flex flex-wrap items-end gap-2">
          {open.status === "draft" && factory.canSubmit && <Button onClick={submit} loading={busy === "submit"} disabled={!!busy}>{t("review.submit")}</Button>}
          {open.status === "in_review" && factory.isCompliance && (
            <>
              <Field label={t("review.decision_comment")} className="min-w-0 basis-full">
                {({ id, describedBy }) => (
                  <textarea id={id} aria-describedby={describedBy} rows={2} value={comment} onChange={(e) => setComment(e.target.value)}
                    className={`${FIELD} ${FIELD_BORDER.normal}`} />
                )}
              </Field>
              <Button onClick={approve} loading={busy === "approve"} disabled={!!busy || !notesComplete}>{t("review.approve")}</Button>
              <Button variant="danger" onClick={reject} loading={busy === "reject"} disabled={!!busy || comment.trim().length < 3}>{t("review.reject")}</Button>
            </>
          )}
          {open.status === "in_review" && !factory.isCompliance && <p className="text-sm text-ink-600">{t("review.waiting")}</p>}
          {open.status === "approved" && factory.isAdmin && <Button onClick={publish} loading={busy === "publish"} disabled={!!busy}>{t("review.publish")}</Button>}
          {open.status === "approved" && !factory.isAdmin && <p className="text-sm text-ink-600">{t("review.waiting_publish")}</p>}
        </div>
      </Card>
      <PassportText passportId={open.id} />
    </>
  );
}
