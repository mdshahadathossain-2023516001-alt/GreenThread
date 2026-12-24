"use client";

import { ACCOUNT_STATUSES, type AccountStatus } from "@greenthread/schema";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadError } from "@/components/app/Status";
import { Badge, Button, Card, DataTable, Dialog, EmptyState, Input, Select, useToast, type BadgeTone } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type User = {
  user_id: string; email: string | null; name: string | null; status: AccountStatus; email_confirmed: boolean; platform_admin: boolean;
  memberships: { name: string; role: string }[]; created_at: string; last_sign_in_at: string | null;
  status_reason: string | null; status_changed_at: string | null;
};
type Result = { data: User[]; total: number; page: number; limit: number };

const TONE: Record<AccountStatus, BadgeTone> = { active: "good", restricted: "warn", suspended: "alert", banned: "alert" };
const REASON_MIN = 3;

/** Platform admins find an account and change its status, always with a reason. */
export function UsersAdmin() {
  const { t } = useTranslation("admin");
  const f = useFormat();
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<User | null>(null);
  const qs = new URLSearchParams({ page: String(page), ...(search ? { search } : {}), ...(status ? { status } : {}) });
  const res = useApi<Result>(`/api/v1/admin/users?${qs}`);
  const rows = res.data?.data ?? [];
  const total = res.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / (res.data?.limit ?? 25)));
  // a refused Google sign-in leaves an account without an email
  const who = (u: User) => u.email || t("no_email");
  const role = (r: string) => (r === "buyer" ? t("buyer") : t(`common:roles.${r}`));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-h2 font-medium text-heading">{t("title")}</h1>
        <p className="text-sm text-muted">{t("subtitle")}</p>
      </div>
      <Card>
        <div className="space-y-4">
          <form className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto]"
            onSubmit={(e) => { e.preventDefault(); setPage(1); setSearch(text.trim()); }}>
            <Input label={t("search")} type="search" maxLength={100} value={text} onChange={(e) => setText(e.target.value)} />
            <Select label={t("status")} value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}>
              <option value="">{t("any")}</option>
              {ACCOUNT_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
            </Select>
            <Button type="submit" variant="secondary">{t("find")}</Button>
          </form>
          {res.error && <LoadError error={res.error} onRetry={res.reload} />}
          {!res.loading && !res.error && <p className="text-xs text-muted" role="status">{t("found", { count: total, total: f.num(total) })}</p>}
          <DataTable
            caption={t("title")} loading={res.loading && !rows.length} rows={rows} rowKey={(u) => u.user_id}
            empty={res.error ? undefined : <EmptyState title={t("none")} />}
            columns={[
              { key: "person", header: t("person"), render: (u) => (
                <div className="min-w-0 max-w-64">
                  {u.name && <p className="font-medium text-fg">{u.name}</p>}
                  <p className={`break-all ${u.name ? "text-xs font-normal text-muted" : "font-medium text-fg"}`}>{who(u)}</p>
                </div>
              ) },
              { key: "status", header: t("status"), render: (u) => (
                <div className="max-w-56 space-y-1">
                  <Badge tone={TONE[u.status]}>{t(`statuses.${u.status}`)}</Badge>
                  {u.status !== "active" && u.status_reason && <p className="whitespace-normal break-words text-xs text-muted">{u.status_reason}</p>}
                </div>
              ) },
              { key: "access", header: t("access"), render: (u) => (
                <ul className="max-w-60 space-y-0.5 whitespace-normal text-xs">
                  {u.platform_admin && <li>{t("platform_admin")}</li>}
                  {u.memberships.map((m) => <li key={m.name + m.role}>{role(m.role)} · {m.name}</li>)}
                  {!u.platform_admin && !u.memberships.length && <li className="text-subtle">{t("no_access")}</li>}
                </ul>
              ) },
              { key: "last", header: t("last_sign_in"), render: (u) => (u.last_sign_in_at ? f.dateTime(u.last_sign_in_at)
                : <span className="text-subtle">{u.email_confirmed ? t("never") : t("unconfirmed")}</span>) },
              { key: "actions", header: "", render: (u) => (u.platform_admin ? null
                : <Button variant="secondary" className="min-h-9 px-3" aria-label={`${t("change")}: ${who(u)}`} onClick={() => setEditing(u)}>{t("change")}</Button>) },
            ]}
          />
          {pages > 1 && (
            <nav aria-label={t("pages")} className="flex items-center justify-end gap-3 text-sm text-muted">
              <Button variant="secondary" disabled={page <= 1 || res.loading} onClick={() => setPage(page - 1)}>{t("previous")}</Button>
              <span>{t("page", { page: f.num(page), pages: f.num(pages) })}</span>
              <Button variant="secondary" disabled={page >= pages || res.loading} onClick={() => setPage(page + 1)}>{t("next")}</Button>
            </nav>
          )}
        </div>
      </Card>
      {editing && <StatusDialog key={editing.user_id} user={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); res.reload(); }} />}
    </div>
  );
}

function StatusDialog({ user, onClose, onSaved }: { user: User; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation("admin");
  const toast = useToast();
  const errorText = useErrorText();
  const [status, setStatus] = useState<AccountStatus>(user.status);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = status !== user.status && reason.trim().length >= REASON_MIN;
  const blocks = status === "suspended" || status === "banned";

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      await send(`/api/v1/admin/users/${user.user_id}`, "PATCH", { status, reason: reason.trim() });
      toast(t("saved", { email: user.email || user.name || t("no_email"), status: t(`statuses.${status}`) }), "saved");
      onSaved();
    } catch (err) {
      toast(errorText(err), "error");
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={t("change")} description={<span className="break-all">{user.email || user.name || t("no_email")}</span>}>
      <form onSubmit={save} className="space-y-4">
        <Select label={t("status")} value={status} onChange={(e) => setStatus(e.target.value as AccountStatus)} hint={t(`effects.${status}`)}>
          {ACCOUNT_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
        </Select>
        <Input label={t("reason")} required minLength={REASON_MIN} maxLength={500} autoComplete="off" value={reason}
          onChange={(e) => setReason(e.target.value)} hint={t("reason_hint")} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>{t("common:dialog.cancel")}</Button>
          <Button type="submit" variant={blocks ? "danger" : "primary"} loading={busy} disabled={!ready}>{t("save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
