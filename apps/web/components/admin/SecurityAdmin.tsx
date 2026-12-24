"use client";

import { ADMIN_SECURITY_EVENTS } from "@greenthread/schema";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadError } from "@/components/app/Status";
import { Badge, Button, Card, DataTable, EmptyState, Select, type BadgeTone } from "@/components/ui";
import { useApi } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Event = { at: string; event: string; email: string | null; actor: string | null; detail: { from?: string; to?: string; reason?: string; role?: string }; ip_prefix: string | null };
type Alert = { ip_prefix: string; failures: number; accounts: number; first_at: string; last_at: string };
type Result = { data: Event[]; alerts: Alert[]; total: number; limit: number };
const TONE: Record<string, BadgeTone> = { LOGIN_FAILED: "warn", LOGIN_BLOCKED: "alert", MFA_REMOVED: "warn", GRANT_ADMIN: "alert" };

/** What a platform admin watches: failed and blocked sign-ins, admin grants, status changes. */
export function SecurityAdmin() {
  const { t } = useTranslation("admin");
  const f = useFormat();
  const [event, setEvent] = useState("");
  const [page, setPage] = useState(1);
  const res = useApi<Result>(`/api/v1/admin/security?${new URLSearchParams({ page: String(page), ...(event ? { event } : {}) })}`);
  const rows = res.data?.data ?? [];
  const alerts = res.data?.alerts ?? [];
  const pages = Math.max(1, Math.ceil((res.data?.total ?? 0) / (res.data?.limit ?? 25)));
  const detail = (e: Event) => {
    if (e.event === "STATUS_CHANGED") return `${t(`statuses.${e.detail.from}`)} → ${t(`statuses.${e.detail.to}`)}. ${e.detail.reason ?? ""}`;
    if (e.detail.reason === "too_many_attempts") return t("security.wrong_limit");
    return e.detail.role ? (e.detail.role === "platform_admin" ? t("platform_admin") : t(`common:roles.${e.detail.role}`)) : "";
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-h2 font-medium text-heading">{t("security.title")}</h1>
        <p className="text-sm text-muted">{t("security.subtitle")}</p>
      </div>
      {alerts.map((a) => (
        <p key={a.ip_prefix} role="alert" className="rounded-card border border-edge-alert bg-tint-alert px-4 py-3 text-sm text-on-alert">
          <span aria-hidden="true">! </span><strong className="font-semibold">{t("security.alert", { ip: a.ip_prefix, failures: f.num(a.failures) })}</strong>{" "}
          {t("security.alert_detail", { accounts: f.num(a.accounts), last: f.dateTime(a.last_at) })}
        </p>
      ))}
      <Card>
        <div className="space-y-4">
          <div className="max-w-xs">
            <Select label={t("security.show")} value={event} onChange={(e) => { setPage(1); setEvent(e.target.value); }}>
              <option value="">{t("security.important")}</option>
              {ADMIN_SECURITY_EVENTS.map((x) => <option key={x} value={x}>{t(`auth:events.${x}`)}</option>)}
            </Select>
          </div>
          {res.error && <LoadError error={res.error} onRetry={res.reload} />}
          <DataTable
            caption={t("security.title")} loading={res.loading && !rows.length} rows={rows} rowKey={(e) => `${e.at}${e.event}${e.email}${rows.indexOf(e)}`}
            empty={res.error ? undefined : <EmptyState title={t("security.none")} />}
            columns={[
              { key: "event", header: t("security.event"), render: (e) => <Badge tone={TONE[e.event] ?? "neutral"}>{t(`auth:events.${e.event}`)}</Badge> },
              { key: "person", header: t("person"), render: (e) => <span className="break-all">{e.email ?? <span className="text-subtle">{t("security.unknown")}</span>}</span> },
              { key: "detail", header: t("security.detail"), render: (e) => (
                <div className="max-w-72 whitespace-normal break-words text-xs">{detail(e)}{e.actor && <p className="text-muted">{t("security.by", { who: e.actor })}</p>}</div>
              ) },
              { key: "network", header: t("security.network"), render: (e) => <span className="font-ledger text-xs">{e.ip_prefix ?? "–"}</span> },
              { key: "at", header: t("security.when"), render: (e) => f.dateTime(e.at) },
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
    </div>
  );
}
