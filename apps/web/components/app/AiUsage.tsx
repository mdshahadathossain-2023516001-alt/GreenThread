"use client";

import { useTranslation } from "react-i18next";
import { Card, DataTable, EmptyState } from "@/components/ui";
import { useApi } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { Loading, LoadError } from "./Status";

type Usage = {
  month_start: string; spent_usd: number; limit_usd: number | null;
  tasks: { task: string; calls: number; cost_usd: number; cache_hits: number; batched: number; blocked: number }[];
};

/** This month's AI calls and cost against the factory's limit (plan 3: budget guard). */
export function AiUsage({ factoryId }: { factoryId: string }) {
  const { t } = useTranslation("settings");
  const f = useFormat();
  const res = useApi<{ data: Usage }>(`/api/v1/factories/${factoryId}/ai-usage`);
  const usd = (x: number) => "US$ " + f.num(x, 2);
  const u = res.data?.data;
  return (
    <Card title={t("ai_title")}>
      {res.error && <LoadError error={res.error} onRetry={res.reload} />}
      {res.loading ? <Loading /> : u && (
        <>
          <p className="text-sm text-ink-800">
            {t("ai_spent", { spent: usd(u.spent_usd), limit: u.limit_usd == null ? t("ai_default_limit") : usd(u.limit_usd) })}
          </p>
          <DataTable
            caption={t("ai_title")}
            rows={u.tasks}
            rowKey={(r) => r.task}
            empty={<EmptyState title={t("ai_empty")} />}
            columns={[
              { key: "task", header: t("ai_task"), render: (r) => t(`ai_tasks.${r.task}`) },
              { key: "calls", header: t("ai_calls"), numeric: true, render: (r) => f.num(r.calls) },
              { key: "cache", header: t("ai_cache_hits"), numeric: true, render: (r) => f.num(r.cache_hits) },
              { key: "batch", header: t("ai_batched"), numeric: true, render: (r) => f.num(r.batched) },
              { key: "blocked", header: t("ai_blocked"), numeric: true, render: (r) => f.num(r.blocked) },
              { key: "cost", header: t("ai_cost"), numeric: true, render: (r) => f.num(r.cost_usd, 4) },
            ]}
          />
          <p className="mt-2 text-xs text-ink-500">{t("ai_note")}</p>
        </>
      )}
    </Card>
  );
}
