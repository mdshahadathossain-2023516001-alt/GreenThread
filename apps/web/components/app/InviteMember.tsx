"use client";

import { ASSIGNABLE_ROLES } from "@greenthread/schema";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Select, useToast } from "@/components/ui";
import { send, useErrorText } from "@/lib/api-client";
import { nextDay, zonedMidnight } from "@/lib/zoned";
import { useFactory } from "./FactoryContext";
import { PendingInvites } from "./PendingInvites";

/** Factory admins invite a member through the existing POST /factories/{id}/members.
 *  Auditor access must end (the API requires valid_until): the end date is sent as
 *  the end of that day in the factory's time zone. */
export function InviteMember({ onAdded }: { onAdded: () => void }) {
  const { t } = useTranslation("settings");
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<(typeof ASSIGNABLE_ROLES)[number]>("energy_manager");
  const [until, setUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const needsEnd = role === "auditor" && !until;

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    if (needsEnd) return;
    setBusy(true);
    try {
      const { data } = await send<{ data: { status: "added" | "invited" } }>(`/api/v1/factories/${factory.id}/members`, "POST", {
        email: email.trim(), role, ...(until ? { valid_until: zonedMidnight(nextDay(until), factory.timezone) } : {}),
      });
      toast(t(data.status === "added" ? "members.added" : "members.invited", { email: email.trim(), role: t(`common:roles.${role}`) }), "saved");
      setSent((n) => n + 1);
      if (data.status === "added") onAdded();
      setEmail("");
      setUntil("");
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <form onSubmit={invite} className="grid max-w-2xl gap-4 sm:grid-cols-2">
      <p className="text-sm text-muted sm:col-span-2">{t("members.help")}</p>
      <Input className="sm:col-span-2" label={t("members.email")} type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Select label={t("members.role")} value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
        {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{t(`common:roles.${r}`)}</option>)}
      </Select>
      <Input label={t("members.until")} type="date" value={until} onChange={(e) => setUntil(e.target.value)} required={role === "auditor"}
        hint={t("members.until_hint")} error={needsEnd && email ? t("members.until_required") : undefined} />
      <div className="sm:col-span-2"><Button type="submit" loading={busy} disabled={busy || needsEnd || !email.trim()}>{t("members.invite")}</Button></div>
    </form>
    <PendingInvites key={sent} />
    </>
  );
}
