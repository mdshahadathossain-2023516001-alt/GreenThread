"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFactory } from "@/components/app/FactoryContext";
import { Loading, LoadError } from "@/components/app/Status";
import { Badge, Button, Card, DataTable, EmptyState } from "@/components/ui";
import { useApi } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Row = {
  kind: "change" | "mcp"; id: string; at: string; actor_id: string | null; action: string;
  entity: string | null; entity_id: string | null; status: string | null; duration_ms: number | null; input_hash: string | null;
};

const TONE: Record<string, "good" | "warn" | "alert" | "neutral"> = {
  ok: "good", not_permitted: "alert", unauthenticated: "alert", invalid: "warn", not_found: "neutral", error: "alert",
};

/** Data changes (audit_log) and MCP tool calls (mcp_tool_calls), side by side. */
export default function Audit() {
  const { t } = useTranslation("audit");
  const f = useFormat();
  const factory = useFactory();
  const [kind, setKind] = useState<"all" | "change" | "mcp">("all");
  const [before, setBefore] = useState<string | null>(null);
  const url = `/api/v1/factories/${factory.id}/audit?kind=${kind}${before ? `&before=${encodeURIComponent(before)}` : ""}`;
  const res = useApi<{ data: Row[]; next_before: string | null }>(url);

  if (!factory.canAudit) return <EmptyState title={t("empty")} />;
  const who = (r: Row) => (r.actor_id ? <span className="font-mono text-xs" title={r.actor_id}>{r.actor_id.slice(0, 8)}</span> : t("anonymous"));
  const what = (r: Row) => (r.kind === "mcp" ? r.action : `${t(`actions.${r.action}`, { defaultValue: r.action })} ${r.entity ?? ""}`);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <p className="text-sm text-ink-600">{t("subtitle")}</p>
      </div>
      <Card title={t("title")}>
        <label className="mb-3 inline-flex items-center gap-2 text-sm text-ink-800">{t("filter")}
          <select value={kind} onChange={(e) => { setBefore(null); setKind(e.target.value as typeof kind); }}
            className="rounded-lg border border-ink-300 px-2 py-1 text-base">
            <option value="all">{t("all")}</option>
            <option value="change">{t("only_changes")}</option>
            <option value="mcp">{t("only_mcp")}</option>
          </select>
        </label>
        {res.error && <LoadError error={res.error} onRetry={res.reload} />}
        {res.loading ? <Loading /> : (
          <DataTable
            caption={t("title")}
            rows={res.data?.data ?? []}
            rowKey={(r) => r.id}
            empty={<EmptyState title={t("empty")} />}
            columns={[
              { key: "at", header: t("when"), render: (r) => f.dateTime(r.at) },
              { key: "kind", header: t("kind"), render: (r) => <Badge tone={r.kind === "mcp" ? "neutral" : "good"}>{t(`kinds.${r.kind}`)}</Badge> },
              { key: "what", header: t("what"), render: (r) => <span className={r.kind === "mcp" ? "font-mono text-xs" : ""}>{what(r)}</span> },
              { key: "who", header: t("who"), render: who },
              { key: "result", header: t("result"), render: (r) => (r.status
                ? <Badge tone={TONE[r.status] ?? "neutral"}>{t(`statuses.${r.status}`, { defaultValue: r.status })}</Badge> : null) },
              { key: "ms", header: t("duration"), numeric: true, render: (r) => (r.duration_ms == null ? "" : t("ms", { ms: f.num(r.duration_ms) })) },
            ]}
          />
        )}
        <div className="mt-3 flex items-center justify-between gap-2">
          <p className="text-xs text-ink-500">{t("input_note")}</p>
          {res.data?.next_before && <Button variant="secondary" onClick={() => setBefore(res.data!.next_before)}>{t("more")}</Button>}
        </div>
      </Card>
    </div>
  );
}
