"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadError } from "@/components/app/Status";
import { Badge, Button, Card, DataTable, Dialog, EmptyState, Input, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Org = {
  id: string; name: string; country: string | null; email_domain: string | null; verified_at: string | null; rejected_at: string | null;
  review_note: string | null; created_at: string; members: number; admins: string[];
};
const NOTE_MIN = 3;

/** Platform admins verify a buyer organisation, or reject it with a reason. */
export function BuyerOrgsAdmin() {
  const { t } = useTranslation("admin");
  const f = useFormat();
  const res = useApi<{ data: Org[] }>("/api/v1/admin/buyer-orgs");
  const [review, setReview] = useState<{ org: Org; verify: boolean } | null>(null);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-h2 font-medium text-heading">{t("orgs.title")}</h1>
        <p className="max-w-2xl text-sm text-muted">{t("orgs.subtitle")}</p>
      </div>
      <Card>
        {res.error ? <LoadError error={res.error} onRetry={res.reload} /> : (
          <DataTable
            caption={t("orgs.title")} loading={res.loading && !res.data} rows={res.data?.data ?? []} rowKey={(o) => o.id} empty={<EmptyState title={t("orgs.none")} />}
            columns={[
              { key: "org", header: t("orgs.org"), render: (o) => (
                <div className="max-w-64 whitespace-normal">
                  <p className="font-medium text-fg">{o.name}</p>
                  <p className="break-all text-xs font-normal text-muted">{[o.country, o.email_domain ? `@${o.email_domain}` : t("orgs.no_domain")].filter(Boolean).join(" · ")}</p>
                </div>
              ) },
              { key: "status", header: t("status"), render: (o) => (
                <div className="max-w-56 space-y-1">
                  <Badge tone={o.verified_at ? "good" : o.rejected_at ? "alert" : "warn"}>{t(o.verified_at ? "orgs.verified" : o.rejected_at ? "orgs.rejected" : "orgs.waiting")}</Badge>
                  {o.review_note && <p className="whitespace-normal break-words text-xs text-muted">{o.review_note}</p>}
                </div>
              ) },
              { key: "admins", header: t("orgs.admins"), render: (o) => (o.admins.length
                ? <ul className="max-w-60 whitespace-normal text-xs">{o.admins.map((a) => <li key={a} className="break-all">{a}</li>)}</ul> : <span className="text-subtle">{t("orgs.no_admin")}</span>) },
              { key: "members", header: t("orgs.members"), numeric: true, render: (o) => f.num(o.members) },
              { key: "actions", header: "", render: (o) => (
                <div className="flex justify-end gap-1">
                  {!o.verified_at && <Button variant="secondary" className="min-h-9 px-2.5" aria-label={`${t("orgs.verify")}: ${o.name}`} onClick={() => setReview({ org: o, verify: true })}>{t("orgs.verify")}</Button>}
                  {!o.rejected_at && <Button variant="ghost" className="min-h-9 px-2" aria-label={`${t("orgs.reject")}: ${o.name}`} onClick={() => setReview({ org: o, verify: false })}>{t("orgs.reject")}</Button>}
                </div>
              ) },
            ]}
          />
        )}
      </Card>
      {review && <ReviewDialog key={review.org.id + review.verify} {...review} onClose={() => setReview(null)} onSaved={() => { setReview(null); res.reload(); }} />}
    </div>
  );
}

function ReviewDialog({ org, verify, onClose, onSaved }: { org: Org; verify: boolean; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation("admin");
  const toast = useToast();
  const errorText = useErrorText();
  const [domain, setDomain] = useState(org.email_domain ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = verify ? /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(domain.trim()) : note.trim().length >= NOTE_MIN;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      await send(`/api/v1/admin/buyer-orgs/${org.id}/verify`, "POST",
        { verified: verify, ...(note.trim() ? { note: note.trim() } : {}), ...(verify ? { email_domain: domain.trim() } : {}) });
      toast(t(verify ? "orgs.saved_verified" : "orgs.saved_rejected", { name: org.name }), "saved");
      onSaved();
    } catch (err) {
      toast(errorText(err), "error");
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={t(verify ? "orgs.verify_title" : "orgs.reject_title", { name: org.name })} description={t(verify ? "orgs.verify_body" : "orgs.reject_body")}>
      <form onSubmit={save} className="space-y-4">
        {verify && <Input label={t("orgs.domain")} required maxLength={253} autoComplete="off" value={domain} onChange={(e) => setDomain(e.target.value)} hint={t("orgs.domain_hint")} />}
        <Input label={t(verify ? "orgs.note" : "reason")} required={!verify} maxLength={500} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} hint={t("reason_hint")} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>{t("common:dialog.cancel")}</Button>
          <Button type="submit" variant={verify ? "primary" : "danger"} loading={busy} disabled={!ready}>{t(verify ? "orgs.verify" : "orgs.reject")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
