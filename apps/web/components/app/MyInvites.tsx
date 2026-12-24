"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, useToast } from "@/components/ui";
import { send, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

export type MyInvite = { id: string; kind: string; org_name: string; role: string; valid_until: string | null; expires_at: string };

/** Invites waiting for the signed-in person: nobody joins a factory or a buyer organisation
 *  without accepting here. */
export function MyInvites({ invites }: { invites: MyInvite[] }) {
  const { t } = useTranslation("common");
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const errorText = useErrorText();
  const [busy, setBusy] = useState("");

  async function answer(i: MyInvite, accept: boolean) {
    setBusy(i.id + accept);
    try {
      const { data } = await send<{ data: { factory_id?: string | null } }>(`/api/v1/invites/${i.id}`, "POST", { accept });
      toast(t(accept ? "my_invites.accepted" : "my_invites.declined", { name: i.org_name }), "saved");
      if (data.factory_id) router.push(`/app/f/${data.factory_id}`);
      else router.refresh();
    } catch (e) {
      toast(errorText(e), "error");
      router.refresh();   // cancelled or expired meanwhile
    } finally {
      setBusy("");
    }
  }

  return (
    <section aria-label={t("my_invites.title")} className="space-y-3">
      <h2 className="font-display text-h3 font-medium text-heading">{t("my_invites.title")}</h2>
      <ul className="space-y-3">
        {invites.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-line bg-surface p-5">
            <div className="min-w-0">
              <p className="break-words font-semibold text-heading">{i.org_name}</p>
              <p className="text-sm text-fg-2">{t("my_invites.as", { role: t(`roles.${i.role}`) })}</p>
              <p className="text-xs text-muted">{t("my_invites.until", { date: f.dateTime(i.expires_at) })}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={!!busy} loading={busy === `${i.id}false`} aria-label={`${t("my_invites.decline")}: ${i.org_name}`} onClick={() => answer(i, false)}>{t("my_invites.decline")}</Button>
              <Button disabled={!!busy} loading={busy === `${i.id}true`} aria-label={`${t("my_invites.accept")}: ${i.org_name}`} onClick={() => answer(i, true)}>{t("my_invites.accept")}</Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
