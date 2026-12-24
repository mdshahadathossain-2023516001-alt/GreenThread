"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, DataTable, EmptyState, Input, Select, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { useFactory } from "./FactoryContext";
import { PendingInvites } from "./PendingInvites";
import { LoadError } from "./Status";

type Org = { id: string; name: string; country: string | null; email_domain: string | null; verified: boolean; orders: number };

/** The buyer organisations a factory shares with, and inviting a buyer to a verified one. */
export function Buyers() {
  const { t } = useTranslation("settings");
  const f = useFormat();
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const base = `/api/v1/factories/${factory.id}`;
  const res = useApi<{ data: { shared: Org[]; verified: Org[] } }>(`${base}/buyers`);
  const [org, setOrg] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const verified = res.data?.data.verified ?? [];
  const chosen = verified.find((o) => o.id === org) ?? verified[0];
  const wrongDomain = !!chosen && email.includes("@") && !email.trim().toLowerCase().endsWith(`@${chosen.email_domain}`);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen || wrongDomain) return;
    setBusy(true);
    try {
      await send(`${base}/buyer-invites`, "POST", { buyer_org_id: chosen.id, email: email.trim() });
      toast(t("buyers.invited", { email: email.trim() }), "saved");
      setEmail("");
      setSent((n) => n + 1);
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  if (res.error) return <LoadError error={res.error} onRetry={res.reload} />;
  return (
    <div className="space-y-6">
      <section aria-label={t("buyers.title")} className="rounded-card border border-line bg-surface p-4 sm:p-5">
        <h3 className="mb-1 text-base font-semibold text-fg">{t("buyers.title")}</h3>
        <p className="mb-3 max-w-2xl text-sm text-muted">{t("buyers.help")}</p>
        <DataTable
          caption={t("buyers.title")} loading={res.loading && !res.data} loadingRows={2} rows={res.data?.data.shared ?? []} rowKey={(o) => o.id}
          empty={<EmptyState title={t("buyers.none")} />}
          columns={[
            { key: "org", header: t("buyers.org"), render: (o) => <span className="font-medium text-fg">{o.name}</span> },
            { key: "country", header: t("buyers.country"), render: (o) => o.country ?? "–" },
            { key: "verified", header: t("buyers.status"), render: (o) => <Badge tone={o.verified ? "good" : "warn"}>{t(o.verified ? "buyers.verified" : "buyers.unverified")}</Badge> },
            { key: "orders", header: t("buyers.orders"), numeric: true, render: (o) => f.num(o.orders) },
          ]}
        />
      </section>
      <section aria-label={t("buyers.invite_title")} className="rounded-card border border-line bg-surface p-4 sm:p-5">
        <h3 className="mb-1 text-base font-semibold text-fg">{t("buyers.invite_title")}</h3>
        {!res.loading && !verified.length ? <p className="text-sm text-muted">{t("buyers.no_verified")}</p> : (
          <form onSubmit={invite} className="grid max-w-2xl gap-4 sm:grid-cols-2">
            <p className="text-sm text-muted sm:col-span-2">{t("buyers.invite_help")}</p>
            <Select label={t("buyers.org")} value={chosen?.id ?? ""} onChange={(e) => setOrg(e.target.value)}>
              {verified.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
            <Input label={t("members.email")} type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)}
              hint={chosen ? t("buyers.domain_hint", { domain: chosen.email_domain }) : undefined}
              error={wrongDomain ? t("buyers.domain_error", { domain: chosen.email_domain }) : undefined} />
            <div className="sm:col-span-2"><Button type="submit" loading={busy} disabled={busy || !chosen || !email.trim() || wrongDomain}>{t("buyers.invite")}</Button></div>
          </form>
        )}
        <PendingInvites key={sent} url={`${base}/buyer-invites`} itemUrl="/api/v1/buyer-invites" second="org_name" />
      </section>
    </div>
  );
}
