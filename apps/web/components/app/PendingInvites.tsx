"use client";

import type { MEMBER_ROLES } from "@greenthread/schema";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, ConfirmDialog, DataTable, Dialog, Input, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { useFactory } from "./FactoryContext";
import { LoadError } from "./Status";

type Invite = { id: string; email: string; role: (typeof MEMBER_ROLES)[number]; valid_until: string | null; created_at: string; expires_at: string };

/** Invites nobody has used yet. GreenThread sends no invite emails, so the admin copies
 *  the sign-up link and sends it. An invite lasts 7 days; renewing starts them again. */
export function PendingInvites() {
  const { t } = useTranslation("settings");
  const f = useFormat();
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const base = `/api/v1/factories/${factory.id}`;
  const invites = useApi<{ data: Invite[] }>(`${base}/invites`);
  const [cancelling, setCancelling] = useState<Invite | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = invites.data?.data ?? [];
  const expired = (i: Invite) => new Date(i.expires_at) <= new Date();

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      toast(ok, "saved");
      invites.reload();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
      setCancelling(null);
    }
  }

  async function copy(i: Invite) {
    const link = `${window.location.origin}/signup?email=${encodeURIComponent(i.email)}`;
    try {
      await navigator.clipboard.writeText(link);
      toast(t("invites.copied"), "saved");
    } catch {
      setLink(link);   // no clipboard permission: show the link to copy by hand
    }
  }

  if (invites.error) return <LoadError error={invites.error} onRetry={invites.reload} />;
  if (!invites.loading && !rows.length) return null;
  return (
    <section aria-label={t("invites.title")} className="mt-6 border-t border-line-soft pt-5">
      <h3 className="text-base font-semibold text-fg">{t("invites.title")}</h3>
      <p className="mb-3 mt-1 max-w-2xl text-sm text-muted">{t("invites.help")}</p>
      <DataTable
        caption={t("invites.title")} loading={invites.loading && !rows.length} loadingRows={2} rows={rows} rowKey={(i) => i.id}
        columns={[
          { key: "email", header: t("members.email"), render: (i) => <span className="break-all">{i.email}</span> },
          { key: "role", header: t("members.role"), render: (i) => t(`common:roles.${i.role}`) },
          { key: "expires", header: t("invites.expires"), render: (i) => (expired(i)
            ? <Badge tone="alert">{t("invites.expired")}</Badge> : f.dateTime(i.expires_at)) },
          { key: "actions", header: "", render: (i) => (
            <div className="flex flex-wrap justify-end gap-2">
              {expired(i)
                ? <Button className="min-h-9 px-3" variant="secondary" disabled={busy} aria-label={`${t("invites.renew")}: ${i.email}`}
                    onClick={() => run(() => send(`${base}/members`, "POST", { email: i.email, role: i.role, ...(i.valid_until ? { valid_until: i.valid_until } : {}) }), t("invites.renewed"))}>{t("invites.renew")}</Button>
                : <Button className="min-h-9 px-3" variant="secondary" aria-label={`${t("invites.copy")}: ${i.email}`} onClick={() => copy(i)}>{t("invites.copy")}</Button>}
              <Button className="min-h-9 px-3" variant="ghost" disabled={busy} aria-label={`${t("invites.cancel")}: ${i.email}`} onClick={() => setCancelling(i)}>{t("invites.cancel")}</Button>
            </div>
          ) },
        ]}
      />
      <Dialog open={!!link} onClose={() => setLink("")} title={t("invites.copy")}>
        <Input label={t("invites.link")} readOnly value={link} onFocus={(e) => e.target.select()} />
      </Dialog>
      <ConfirmDialog open={!!cancelling} onClose={() => setCancelling(null)} destructive busy={busy}
        title={t("invites.cancel_title")} description={t("invites.cancel_body", { email: cancelling?.email ?? "" })} confirmLabel={t("invites.cancel_confirm")}
        onConfirm={() => cancelling && run(() => send(`${base}/invites/${cancelling.id}`, "DELETE"), t("invites.cancelled"))} />
    </section>
  );
}
