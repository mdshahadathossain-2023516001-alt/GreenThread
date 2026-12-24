"use client";

import { ASSIGNABLE_ROLES } from "@greenthread/schema";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, ConfirmDialog, DataTable, Dialog, Input, Select, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { lastDay, nextDay, zonedMidnight } from "@/lib/zoned";
import { useFactory, type Role } from "./FactoryContext";
import { InviteMember } from "./InviteMember";
import { LoadError } from "./Status";

type Member = {
  user_id: string; email: string; name: string | null; role: Role; extra_roles: Role[];
  valid_until: string | null; joined_at: string; last_sign_in_at: string | null;
};
const DAY = { day: "numeric", month: "short", year: "numeric" } as const;
const locked = (m: Member) => m.role === "factory_admin" || m.extra_roles.includes("factory_admin");

/** Everyone with access to the factory. Factory admins change roles and remove people;
 *  admins themselves are locked, and the database refuses the same things. */
export function Members() {
  const { t } = useTranslation("settings");
  const f = useFormat();
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const url = `/api/v1/factories/${factory.id}/members`;
  const res = useApi<{ data: Member[] }>(url);
  const [editing, setEditing] = useState<Member | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = res.data?.data ?? [];
  const ended = (m: Member) => !!m.valid_until && new Date(m.valid_until) <= new Date();

  async function remove(m: Member) {
    setBusy(true);
    try {
      await send(`${url}/${m.user_id}`, "DELETE");
      toast(t("people.removed", { name: m.name || m.email }), "saved");
      setRemoving(null);
      res.reload();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section aria-label={t("people.title")} className="rounded-card border border-line bg-surface p-4 sm:p-5">
        <h3 className="mb-3 text-base font-semibold text-fg">{t("people.title")}</h3>
        {res.error && <LoadError error={res.error} onRetry={res.reload} />}
        {!res.error && (
          <DataTable
            caption={t("people.title")} loading={res.loading && !rows.length} rows={rows} rowKey={(m) => m.user_id}
            columns={[
              { key: "person", header: t("people.person"), render: (m) => (
                <div className="min-w-0 max-w-64">
                  {m.name && <p className="font-medium text-fg">{m.name}</p>}
                  <p className={`break-all ${m.name ? "text-xs font-normal text-muted" : "font-medium text-fg"}`}>{m.email}</p>
                </div>
              ) },
              { key: "role", header: t("members.role"), render: (m) => (
                <div className="max-w-40 whitespace-normal">
                  <p>{[m.role, ...m.extra_roles].map((r) => t(`common:roles.${r}`)).join(" + ")}</p>
                  {locked(m) && <p className="text-xs text-muted"><svg aria-hidden="true" viewBox="0 0 16 16" className="mr-1 inline size-3 align-[-1px]" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="3" y="7" width="10" height="7" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>{t("people.locked")}</p>}
                </div>
              ) },
              { key: "until", header: t("members.until"), render: (m) => (ended(m) ? <Badge tone="alert">{t("people.ended")}</Badge>
                : m.valid_until ? f.date(`${lastDay(m.valid_until, factory.timezone)}T12:00:00Z`, DAY) : <span className="text-subtle">{t("people.no_end")}</span>) },
              { key: "joined", header: t("people.joined"), render: (m) => f.date(m.joined_at, DAY) },
              { key: "last", header: t("people.last_sign_in"), render: (m) => (m.last_sign_in_at ? f.dateTime(m.last_sign_in_at) : <span className="text-subtle">{t("people.never")}</span>) },
              ...(factory.isAdmin ? [{ key: "actions", header: "", render: (m: Member) => (locked(m) ? null : (
                <div className="flex justify-end gap-1">
                  <Button variant="secondary" className="min-h-9 px-2.5" aria-label={`${t("people.change")}: ${m.email}`} onClick={() => setEditing(m)}>{t("people.change")}</Button>
                  <Button variant="ghost" className="min-h-9 px-2" aria-label={`${t("people.remove")}: ${m.email}`} onClick={() => setRemoving(m)}>{t("people.remove")}</Button>
                </div>
              )) }] : []),
            ]}
          />
        )}
      </section>
      {factory.isAdmin && (
        <section aria-label={t("members.title")} className="rounded-card border border-line bg-surface p-4 sm:p-5">
          <h3 className="mb-1 text-base font-semibold text-fg">{t("members.title")}</h3>
          <InviteMember onAdded={res.reload} />
        </section>
      )}
      {editing && <RoleDialog key={editing.user_id} member={editing} url={url} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); res.reload(); }} />}
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} destructive busy={busy} title={t("people.remove_title", { name: removing?.name || removing?.email || "" })}
        description={t("people.remove_body", { email: removing?.email ?? "" })} confirmLabel={t("people.remove")} onConfirm={() => removing && remove(removing)} />
    </div>
  );
}

function RoleDialog({ member, url, onClose, onSaved }: { member: Member; url: string; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation("settings");
  const { timezone } = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const [role, setRole] = useState<Role>(member.role);
  const [extra, setExtra] = useState(member.extra_roles.includes("compliance_officer"));
  // the last day with access; valid_until is the midnight after it
  const [until, setUntil] = useState(member.valid_until ? lastDay(member.valid_until, timezone) : "");
  const [busy, setBusy] = useState(false);
  const canHaveExtra = role !== "auditor" && role !== "compliance_officer";
  const roles: Role[] = canHaveExtra && extra ? [role, "compliance_officer"] : [role];
  const needsEnd = role === "auditor" && !until;
  const name = member.name || member.email;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (needsEnd) return;
    setBusy(true);
    try {
      await send(`${url}/${member.user_id}`, "PATCH", { role, extra_roles: roles.slice(1), valid_until: until ? zonedMidnight(nextDay(until), timezone) : null });
      toast(t("people.changed", { name }), "saved");
      onSaved();
    } catch (err) {
      toast(errorText(err), "error");
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={t("people.change_title", { name })} description={<span className="break-all">{member.email}</span>}>
      <form onSubmit={save} className="space-y-4">
        <Select label={t("members.role")} value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{t(`common:roles.${r}`)}</option>)}
        </Select>
        {canHaveExtra && (
          <label className="flex items-start gap-2 text-sm text-fg">
            <input type="checkbox" checked={extra} onChange={(e) => setExtra(e.target.checked)} className="mt-0.5 size-4 accent-brand-700" /> {t("people.also_compliance")}
          </label>
        )}
        <Input label={t("members.until")} type="date" value={until} onChange={(e) => setUntil(e.target.value)} required={role === "auditor"}
          hint={t("members.until_hint")} error={needsEnd ? t("members.until_required") : undefined} />
        <p className="rounded-control border border-line bg-sunken p-3 text-sm text-fg" role="status">
          {t("people.summary", { name, roles: roles.map((r) => t(`common:roles.${r}`)).join(" + ") })}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>{t("common:dialog.cancel")}</Button>
          <Button type="submit" loading={busy} disabled={needsEnd}>{t("people.confirm")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
