"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, ConfirmDialog, DataTable, Input, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { PendingInvites } from "./PendingInvites";
import { LoadError } from "./Status";

type Buyer = { user_id: string; email: string; name: string | null; role: "buyer" | "buyer_admin"; joined_at: string; last_sign_in_at: string | null };
export type OrgInfo = { id: string; name: string; country: string | null; email_domain: string | null; verified_at: string | null };
const DAY = { day: "numeric", month: "short", year: "numeric" } as const;

/** The organisation's admin sees its buyers, invites colleagues and removes buyers (not admins). */
export function BuyerOrg({ org }: { org: OrgInfo }) {
  const { t } = useTranslation("settings");
  const f = useFormat();
  const toast = useToast();
  const errorText = useErrorText();
  const base = `/api/v1/buyer-orgs/${org.id}`;
  const res = useApi<{ data: Buyer[] }>(`${base}/members`);
  const [email, setEmail] = useState("");
  const [removing, setRemoving] = useState<Buyer | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const wrongDomain = email.includes("@") && !email.trim().toLowerCase().endsWith(`@${org.email_domain}`);

  async function run(fn: () => Promise<unknown>, ok: string, then: () => void) {
    setBusy(true);
    try {
      await fn();
      toast(ok, "saved");
      then();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="ledger text-subtle">{t("org.label")}</p>
        <h1 className="font-display text-h2 font-medium text-heading">{org.name}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
          <Badge tone={org.verified_at ? "good" : "warn"}>{t(org.verified_at ? "buyers.verified" : "buyers.unverified")}</Badge>
          {[org.country, org.email_domain && `@${org.email_domain}`].filter(Boolean).join(" · ")}
        </p>
      </div>
      <section aria-label={t("org.buyers")} className="rounded-card border border-line bg-surface p-4 sm:p-5">
        <h2 className="mb-3 text-base font-semibold text-fg">{t("org.buyers")}</h2>
        {res.error ? <LoadError error={res.error} onRetry={res.reload} /> : (
          <DataTable
            caption={t("org.buyers")} loading={res.loading && !res.data} loadingRows={3} rows={res.data?.data ?? []} rowKey={(b) => b.user_id}
            columns={[
              { key: "person", header: t("people.person"), render: (b) => (
                <div className="min-w-0 max-w-64">
                  {b.name && <p className="font-medium text-fg">{b.name}</p>}
                  <p className={`break-all ${b.name ? "text-xs font-normal text-muted" : "font-medium text-fg"}`}>{b.email}</p>
                </div>
              ) },
              { key: "role", header: t("members.role"), render: (b) => (
                <div className="max-w-40 whitespace-normal">
                  <p>{t(`common:roles.${b.role}`)}</p>
                  {b.role === "buyer_admin" && <p className="text-xs text-muted">{t("people.locked")}</p>}
                </div>
              ) },
              { key: "joined", header: t("people.joined"), render: (b) => f.date(b.joined_at, DAY) },
              { key: "last", header: t("people.last_sign_in"), render: (b) => (b.last_sign_in_at ? f.dateTime(b.last_sign_in_at) : <span className="text-subtle">{t("people.never")}</span>) },
              { key: "actions", header: "", render: (b) => (b.role === "buyer_admin" ? null
                : <div className="flex justify-end"><Button variant="ghost" className="min-h-9 px-3" aria-label={`${t("people.remove")}: ${b.email}`} onClick={() => setRemoving(b)}>{t("people.remove")}</Button></div>) },
            ]}
          />
        )}
      </section>
      <section aria-label={t("buyers.invite_title")} className="rounded-card border border-line bg-surface p-4 sm:p-5">
        <h2 className="mb-1 text-base font-semibold text-fg">{t("buyers.invite_title")}</h2>
        {!org.verified_at ? <p className="text-sm text-muted">{t("org.unverified_help")}</p> : (
          <form className="max-w-md space-y-4" onSubmit={(e) => {
            e.preventDefault();
            if (!wrongDomain) run(() => send(`${base}/members`, "POST", { email: email.trim() }), t("buyers.invited", { email: email.trim() }), () => { setEmail(""); setSent((n) => n + 1); });
          }}>
            <p className="text-sm text-muted">{t("org.invite_help")}</p>
            <Input label={t("members.email")} type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)}
              hint={t("buyers.domain_hint", { domain: org.email_domain })} error={wrongDomain ? t("buyers.domain_error", { domain: org.email_domain }) : undefined} />
            <Button type="submit" loading={busy && !removing} disabled={busy || !email.trim() || wrongDomain}>{t("buyers.invite")}</Button>
          </form>
        )}
        <PendingInvites key={sent} url={`${base}/invites`} itemUrl="/api/v1/buyer-invites" />
      </section>
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} destructive busy={busy} title={t("people.remove_title", { name: removing?.name || removing?.email || "" })}
        description={t("org.remove_body", { email: removing?.email ?? "", org: org.name })} confirmLabel={t("people.remove")}
        onConfirm={() => removing && run(() => send(`${base}/members/${removing.user_id}`, "DELETE"), t("people.removed", { name: removing.name || removing.email }), () => { setRemoving(null); res.reload(); })} />
    </div>
  );
}
