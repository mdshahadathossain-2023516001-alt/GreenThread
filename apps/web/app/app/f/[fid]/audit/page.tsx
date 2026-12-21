"use client";

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFactory } from "@/components/app/FactoryContext";
import { LoadError } from "@/components/app/Status";
import { Badge, Button, Card, DataTable, EmptyState, Select, Tabs } from "@/components/ui";
import { useApi } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Row = {
  kind: "change" | "mcp"; id: string; at: string; actor_id: string | null; action: string;
  entity: string | null; entity_id: string | null; status: string | null; duration_ms: number | null; input_hash: string | null;
};
type Kind = "all" | "change" | "mcp";

const TONE: Record<string, "good" | "warn" | "alert" | "neutral"> = {
  ok: "good", not_permitted: "alert", unauthenticated: "alert", invalid: "warn", not_found: "neutral", error: "alert",
};

/** Data changes (audit_log) and AI tool calls (mcp_tool_calls). The tabs choose the
 *  existing `kind` of the audit API; user and action narrow the loaded entries. */
export default function Audit() {
  const { t } = useTranslation("audit");
  const f = useFormat();
  const factory = useFactory();
  const [kind, setKind] = useState<Kind>("all");
  const [before, setBefore] = useState<string | null>(null);
  const [user, setUser] = useState("");
  const [action, setAction] = useState("");
  const url = factory.canAudit ? `/api/v1/factories/${factory.id}/audit?kind=${kind}${before ? `&before=${encodeURIComponent(before)}` : ""}` : null;
  const res = useApi<{ data: Row[]; next_before: string | null }>(url);
  const rows = useMemo(() => res.data?.data ?? [], [res.data]);
  const users = useMemo(() => [...new Set(rows.map((r) => r.actor_id ?? ""))].sort(), [rows]);
  const actions = useMemo(() => [...new Set(rows.map((r) => r.action))].sort(), [rows]);
  const shown = rows.filter((r) => (!user || (r.actor_id ?? "") === user) && (!action || r.action === action));

  if (!factory.canAudit) return <EmptyState title={t("empty")} />;
  const actionLabel = (a: string) => t(`actions.${a}`, { defaultValue: a });
  const who = (r: Row) => (r.actor_id ? <span className="font-ledger text-xs" title={r.actor_id}>{r.actor_id.slice(0, 8)}</span> : t("anonymous"));
  const what = (r: Row) => (r.kind === "mcp" ? <span className="font-ledger text-xs">{r.action}</span> : `${actionLabel(r.action)} ${r.entity ?? ""}`);
  const choose = (k: string) => { setKind(k as Kind); setBefore(null); setUser(""); setAction(""); };

  const body = (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:max-w-xl">
        <Select label={t("filter_user")} value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="">{t("any")}</option>
          {users.map((u) => <option key={u || "anon"} value={u}>{u ? u.slice(0, 8) : t("anonymous")}</option>)}
        </Select>
        <Select label={t("filter_action")} value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">{t("any")}</option>
          {actions.map((a) => <option key={a} value={a}>{actionLabel(a)}</option>)}
        </Select>
      </div>
      {res.error && <LoadError error={res.error} onRetry={res.reload} />}
      {!res.loading && rows.length > 0 && (user || action) && (
        <p className="text-xs text-ink-600" role="status">{t("shown", { shown: f.num(shown.length), total: f.num(rows.length) })}</p>
      )}
      <DataTable
        caption={t("title")}
        loading={res.loading}
        rows={shown}
        rowKey={(r) => `${r.kind}-${r.id}`}
        empty={<EmptyState title={rows.length ? t("no_match") : t("empty")} />}
        columns={[
          { key: "at", header: t("when"), render: (r) => f.dateTime(r.at) },
          { key: "kind", header: t("kind"), render: (r) => <Badge tone={r.kind === "mcp" ? "neutral" : "good"}>{t(`kinds.${r.kind}`)}</Badge> },
          { key: "what", header: t("what"), render: what },
          { key: "who", header: t("who"), render: who },
          { key: "result", header: t("result"), render: (r) => (r.status
            ? <Badge tone={TONE[r.status] ?? "neutral"}>{t(`statuses.${r.status}`, { defaultValue: r.status })}</Badge> : null) },
          { key: "ms", header: t("duration"), numeric: true, render: (r) => (r.duration_ms == null ? "" : t("ms", { ms: f.num(r.duration_ms) })) },
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-600">{t("input_note")}</p>
        {res.data?.next_before && <Button variant="secondary" onClick={() => setBefore(res.data!.next_before)}>{t("more")}</Button>}
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-h2 font-medium text-brand-900">{t("title")}</h2>
        <p className="text-sm text-ink-600">{t("subtitle")}</p>
      </div>
      <Card>
        <Tabs label={t("tabs_label")} value={kind} onChange={choose} items={[
          { id: "all", label: t("all"), content: kind === "all" ? body : null },
          { id: "change", label: t("only_changes"), content: kind === "change" ? body : null },
          { id: "mcp", label: t("only_mcp"), content: kind === "mcp" ? body : null },
        ]} />
      </Card>
    </div>
  );
}
