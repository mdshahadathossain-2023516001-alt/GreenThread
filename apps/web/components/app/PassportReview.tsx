"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Card } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { useFactory } from "./FactoryContext";
import { PassportText } from "./PassportText";

type Flag = {
  id: string; rule: string; severity: "blocking" | "info"; message: string; details: Record<string, unknown>;
  cleared_at: string | null; clear_note: string | null;
};
type Version = {
  id: string; version: number; status: "draft" | "in_review" | "approved" | "rejected" | "published" | "superseded";
  submitted_at: string | null; approved_at: string | null; approval_comment: string | null; rejected_at: string | null;
  rejection_reason: string | null; published_at: string | null; flags: Flag[];
};

const TONE = { draft: "warn", in_review: "warn", approved: "good", rejected: "alert", published: "good", superseded: "neutral" } as const;

/** Draft -> in review -> approved (compliance officer) -> published (signed). */
export function PassportReview({ orderId, onChange }: { orderId: string; onChange?: () => void }) {
  const { t, i18n } = useTranslation("orders");
  const f = useFormat();
  const factory = useFactory();
  const errorText = useErrorText();
  const res = useApi<{ data: Version[] }>(`/api/v1/orders/${orderId}/passports`);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "good" | "alert"; text: string } | null>(null);
  const open = res.data?.data.find((v) => ["draft", "in_review", "approved"].includes(v.status)) ?? res.data?.data[0];

  async function act(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ tone: "good", text: ok });
      res.reload();
      onChange?.();
    } catch (e) {
      setMsg({ tone: "alert", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;
  const blocking = open.flags.filter((x) => x.severity === "blocking" && !x.cleared_at);
  const flagText = (x: Flag) => (i18n.language === "en" ? x.message : t(`flags.${x.rule}`, { defaultValue: x.message }));

  const submit = () => act(() => send(`/api/v1/passports/${open.id}/submit`, "POST", {}), t("review.submitted"));
  const approve = () => act(() => send(`/api/v1/passports/${open.id}/review`, "POST", {
    decision: "approve", comment: comment || undefined,
    cleared: blocking.map((x) => ({ flag_id: x.id, note: (notes[x.id] ?? "").trim() })),
  }), t("review.approved"));
  const reject = () => act(() => send(`/api/v1/passports/${open.id}/review`, "POST", { decision: "reject", comment }), t("review.rejected"));
  const publish = () => act(() => send(`/api/v1/orders/${orderId}/passports/${open.version}/publish`, "POST", {}), t("review.published"));
  const notesComplete = blocking.every((x) => (notes[x.id] ?? "").trim().length >= 3);

  return (
    <>
    <Card title={t("review.title")}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={TONE[open.status]}>{t(`status.${open.status}`)} · {t("version", { v: f.num(open.version) })}</Badge>
        {open.submitted_at && <span className="text-ink-600">{t("review.submitted_at", { when: f.dateTime(open.submitted_at) })}</span>}
        {open.approved_at && <span className="text-ink-600">{t("review.approved_at", { when: f.dateTime(open.approved_at) })}</span>}
      </div>
      {open.approval_comment && <p className="mt-2 text-sm text-ink-700">{t("review.comment")}: {open.approval_comment}</p>}
      {open.status === "rejected" && open.rejection_reason && (
        <p className="mt-2 rounded-lg bg-alert-50 p-3 text-sm text-alert-700">{t("review.rejection_reason")}: {open.rejection_reason}</p>
      )}

      {open.flags.length > 0 && (
        <ul className="mt-3 space-y-2">
          {open.flags.map((x) => (
            <li key={x.id} className="rounded-lg border border-ink-200 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={x.cleared_at ? "good" : x.severity === "blocking" ? "alert" : "neutral"}>
                  {x.cleared_at ? t("review.cleared") : x.severity === "blocking" ? t("review.must_clear") : t("review.info")}
                </Badge>
                <span className="text-ink-900">{flagText(x)}</span>
              </div>
              {x.clear_note && <p className="mt-1 text-ink-600">{t("review.note")}: {x.clear_note}</p>}
              {factory.isCompliance && open.status === "in_review" && x.severity === "blocking" && !x.cleared_at && (
                <label className="mt-2 block text-ink-800">{t("review.clear_note")}
                  <input value={notes[x.id] ?? ""} onChange={(e) => setNotes((n) => ({ ...n, [x.id]: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-ink-300 px-3 py-2 text-base" />
                </label>
              )}
            </li>
          ))}
        </ul>
      )}

      {msg && <p role="status" className={`mt-3 text-sm ${msg.tone === "good" ? "text-brand-700" : "text-alert-600"}`}>{msg.text}</p>}

      <div className="mt-4 flex flex-wrap items-end gap-2">
        {open.status === "draft" && factory.canSubmit && <Button onClick={submit} disabled={busy}>{t("review.submit")}</Button>}
        {open.status === "in_review" && factory.isCompliance && (
          <>
            <label className="min-w-64 flex-1 text-sm text-ink-800">{t("review.decision_comment")}
              <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-ink-300 px-3 py-2 text-base" />
            </label>
            <Button onClick={approve} disabled={busy || !notesComplete}>{t("review.approve")}</Button>
            <Button variant="danger" onClick={reject} disabled={busy || comment.trim().length < 3}>{t("review.reject")}</Button>
          </>
        )}
        {open.status === "in_review" && !factory.isCompliance && <p className="text-sm text-ink-600">{t("review.waiting")}</p>}
        {open.status === "approved" && factory.isAdmin && <Button onClick={publish} disabled={busy}>{t("review.publish")}</Button>}
        {open.status === "approved" && !factory.isAdmin && <p className="text-sm text-ink-600">{t("review.waiting_publish")}</p>}
      </div>
    </Card>
    <PassportText passportId={open.id} />
    </>
  );
}
