"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadError } from "@/components/app/Status";
import { Button, Card, ConfirmDialog, DataTable, Dialog, EmptyState, Input, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Admin = { user_id: string; email: string; name: string | null };
type Factory = { id: string; name: string; city: string | null; country: string; created_at: string; members: number; admins: Admin[] };
const URL = "/api/v1/admin/factories";
const DAY = { day: "numeric", month: "short", year: "numeric" } as const;

/** The GreenThread team creates factories and picks who runs them. The database checks the same rules. */
export function FactoriesAdmin() {
  const { t } = useTranslation("admin");
  const f = useFormat();
  const toast = useToast();
  const errorText = useErrorText();
  const res = useApi<{ data: Factory[] }>(URL);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<Factory | null>(null);
  const [removing, setRemoving] = useState<{ factory: Factory; admin: Admin } | null>(null);
  const rows = res.data?.data ?? [];

  async function run(job: () => Promise<unknown>, done: string, after: () => void) {
    setBusy(true);
    try {
      await job();
      toast(done, "saved");
      after();
      res.reload();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }

  function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const v = Object.fromEntries(new FormData(form)) as Record<string, string>;
    run(() => send(URL, "POST", { name: v.name, city: v.city, admin_email: v.admin_email }),
      t("factories.created", { name: v.name.trim(), email: v.admin_email.trim() }), () => form.reset());
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-h2 font-medium text-heading">{t("factories.title")}</h1>
        <p className="text-sm text-muted">{t("factories.subtitle")}</p>
      </div>
      <Card title={t("factories.new")}>
        <form onSubmit={create} className="grid gap-4 sm:grid-cols-2">
          <Input label={t("factories.name")} name="name" required maxLength={200} autoComplete="off" />
          <Input label={t("factories.city")} name="city" maxLength={100} autoComplete="off" hint={t("factories.country_hint")} />
          <Input className="sm:col-span-2" label={t("factories.admin_email")} name="admin_email" type="email" required maxLength={254} autoComplete="off" hint={t("factories.email_hint")} />
          <div className="sm:col-span-2"><Button type="submit" loading={busy && !adding && !removing}>{t("factories.create")}</Button></div>
        </form>
      </Card>
      <Card title={t("factories.list")}>
        {res.error && <LoadError error={res.error} onRetry={res.reload} />}
        <DataTable
          caption={t("factories.list")} loading={res.loading && !rows.length} rows={rows} rowKey={(x) => x.id}
          empty={res.error ? undefined : <EmptyState title={t("factories.none")} />}
          columns={[
            { key: "name", header: t("factories.name"), render: (x) => (
              <div className="min-w-0 max-w-56 whitespace-normal">
                <p className="font-medium text-fg">{x.name}</p>
                {x.city && <p className="text-xs font-normal text-muted">{x.city}</p>}
              </div>
            ) },
            { key: "admins", header: t("factories.admins"), render: (x) => (
              <ul className="max-w-80 space-y-1">
                {x.admins.map((a) => (
                  <li key={a.user_id} className="flex flex-wrap items-center gap-x-1">
                    <span className="min-w-0 whitespace-normal break-all">{a.email}</span>
                    {x.admins.length > 1 && (
                      <Button variant="ghost" className="min-h-9 px-2" aria-label={`${t("factories.remove")}: ${a.email}, ${x.name}`}
                        onClick={() => setRemoving({ factory: x, admin: a })}>{t("factories.remove")}</Button>
                    )}
                  </li>
                ))}
              </ul>
            ) },
            { key: "members", header: t("factories.members"), numeric: true, render: (x) => f.num(x.members) },
            { key: "since", header: t("factories.since"), render: (x) => f.date(x.created_at, DAY) },
            { key: "actions", header: "", render: (x) => (
              <Button variant="secondary" className="min-h-9 px-3" aria-label={`${t("factories.add")}: ${x.name}`} onClick={() => setAdding(x)}>{t("factories.add")}</Button>
            ) },
          ]}
        />
      </Card>
      <Dialog open={!!adding} onClose={() => setAdding(null)} title={t("factories.add")} description={adding?.name}>
        {adding && (
          <form className="space-y-4" onSubmit={(e) => {
            e.preventDefault();
            const email = String(new FormData(e.currentTarget).get("email")).trim();
            run(() => send(`${URL}/${adding.id}/admins`, "POST", { email }), t("factories.added", { email, name: adding.name }), () => setAdding(null));
          }}>
            <Input label={t("factories.email")} name="email" type="email" required maxLength={254} autoComplete="off" hint={t("factories.email_hint")} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setAdding(null)} disabled={busy}>{t("common:dialog.cancel")}</Button>
              <Button type="submit" loading={busy}>{t("factories.add")}</Button>
            </div>
          </form>
        )}
      </Dialog>
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} destructive busy={busy} confirmLabel={t("factories.remove")}
        title={t("factories.remove_title")} description={removing ? t("factories.remove_body", { email: removing.admin.email, name: removing.factory.name }) : ""}
        onConfirm={() => removing && run(() => send(`${URL}/${removing.factory.id}/admins/${removing.admin.user_id}`, "DELETE"),
          t("factories.removed", { email: removing.admin.email, name: removing.factory.name }), () => setRemoving(null))} />
    </div>
  );
}
