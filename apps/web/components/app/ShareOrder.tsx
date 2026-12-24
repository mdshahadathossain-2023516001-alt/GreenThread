"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Card, ConfirmDialog, Dialog, Input, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { useFactory } from "./FactoryContext";
import { LoadError } from "./Status";

type Access = { id: string; buyer_email: string | null; buyer_org_id: string | null; buyer_org_name: string | null; granted_at: string };

/** Who sees this order. Factory admins share it with a buyer's email and take it back. */
export function ShareOrder({ orderId, published }: { orderId: string; published: boolean }) {
  const { t } = useTranslation("orders");
  const f = useFormat();
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const url = `/api/v1/orders/${orderId}/share`;
  const list = useApi<{ data: Access[] }>(url);
  const [email, setEmail] = useState("");
  const [stopping, setStopping] = useState<Access | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = list.data?.data ?? [];
  const name = (a: Access | null) => a?.buyer_email ?? a?.buyer_org_name ?? "";

  async function run(body: object, done: string) {
    setBusy(true);
    try {
      await send(url, "POST", body);
      toast(done, "saved");
      setEmail("");
      list.reload();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
      setStopping(null);
    }
  }

  async function copy(to: string) {
    const link = `${window.location.origin}/signup?email=${encodeURIComponent(to)}`;
    try {
      await navigator.clipboard.writeText(link);
      toast(t("share.copied"), "saved");
    } catch {
      setLink(link);   // no clipboard permission: show the link to copy by hand
    }
  }

  return (
    <Card title={t("share.title")}>
      <p className="-mt-1 mb-4 text-sm text-muted">{t("share.help")}{!published && <> {t("share.draft")}</>}</p>
      {list.error ? <LoadError error={list.error} onRetry={list.reload} /> : !list.loading && !rows.length ? <p className="text-sm text-fg-3">{t("share.none")}</p> : (
        <ul className="divide-y divide-line-soft">
          {rows.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="break-all text-sm font-medium text-fg">{name(a)}</p>
                <p className="text-xs text-muted">{t("share.since", { date: f.dateTime(a.granted_at) })}</p>
              </div>
              {factory.isAdmin && (
                <div className="flex flex-wrap gap-2">
                  {a.buyer_email && <Button className="min-h-9 px-3" variant="secondary" aria-label={`${t("share.copy")}: ${name(a)}`} onClick={() => copy(a.buyer_email!)}>{t("share.copy")}</Button>}
                  <Button className="min-h-9 px-3" variant="ghost" disabled={busy} aria-label={`${t("share.stop")}: ${name(a)}`} onClick={() => setStopping(a)}>{t("share.stop")}</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {factory.isAdmin && (
        <form className="mt-4 flex flex-wrap items-end gap-2 border-t border-line-soft pt-4"
          onSubmit={(e) => { e.preventDefault(); void run({ buyer_email: email.trim() }, t("share.shared", { buyer: email.trim() })); }}>
          <Input className="min-w-48 flex-1" label={t("share.email")} type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" loading={busy && !stopping} disabled={busy || !email.trim()}>{t("share.share")}</Button>
        </form>
      )}
      <Dialog open={!!link} onClose={() => setLink("")} title={t("share.copy")}>
        <Input label={t("share.link")} readOnly value={link} onFocus={(e) => e.target.select()} />
      </Dialog>
      <ConfirmDialog open={!!stopping} onClose={() => setStopping(null)} destructive busy={busy}
        title={t("share.stop_title")} description={t("share.stop_body", { buyer: name(stopping) })} confirmLabel={t("share.stop")}
        onConfirm={() => stopping && run({ action: "revoke", ...(stopping.buyer_email ? { buyer_email: stopping.buyer_email } : { buyer_org_id: stopping.buyer_org_id }) },
          t("share.stopped", { buyer: name(stopping) }))} />
    </Card>
  );
}
