"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EnergyBySource } from "@/components/charts/EnergyBySource";
import { EnergyOverTime, type EmissionRow } from "@/components/charts/EnergyOverTime";
import { ForecastVsActual, type ForecastRow } from "@/components/charts/ForecastVsActual";
import { useFactory } from "@/components/app/FactoryContext";
import { RangePicker, type RangeDays } from "@/components/app/RangePicker";
import { RecommendationList, type Rec } from "@/components/app/RecommendationList";
import { LoadError } from "@/components/app/Status";
import { AnimatedNumber } from "@/components/motion/AnimatedNumber";
import { Card, EmptyState, Skeleton, SkeletonGroup, SkeletonText, StatTile, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { sourceShares, type SourceType } from "@/lib/figure";
import { useFormat } from "@/lib/format";

// Rows of GET /emissions also carry each row's data-source shares (emissions_summary).
type Row = EmissionRow & { metered_share?: number | null; filled_share?: number | null; estimated_share?: number | null; bill_share?: number | null; simulated_share?: number | null };
type Emissions = { data: Row[]; totals: { kg_co2e: number }; units: { energy: Record<string, string> } };

function dayStart(offsetDays: number) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString();
}

/** Share of the period's emissions by data source, weighted by each row's kg CO2e. */
function footprintShares(rows: Row[]): Record<SourceType, number> | null {
  const total = rows.reduce((s, r) => s + (r.kg_co2e ?? 0), 0);
  if (!total) return null;
  const w = (k: keyof Row) => rows.reduce((s, r) => s + (r.kg_co2e ?? 0) * (Number(r[k]) || 0), 0) / total;
  return sourceShares({ shares: { measured: w("metered_share"), bill: w("bill_share"), estimated: w("filled_share"), simulated: w("simulated_share") } });
}

export default function Dashboard() {
  const { t } = useTranslation("dashboard");
  const f = useFormat();
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const [days, setDays] = useState<RangeDays>(30);
  const [busy, setBusy] = useState<string | null>(null);
  const base = `/api/v1/factories/${factory.id}`;
  const em = useApi<Emissions>(`${base}/emissions?from=${dayStart(-days)}&to=${dayStart(1)}&group=line,source,day`);
  const fc = useApi<{ data: ForecastRow[]; units: { energy: string } }>(
    factory.role === "merchandiser" ? null : `${base}/forecasts?from=${dayStart(-3)}&to=${dayStart(2)}`);
  const recs = useApi<{ data: Rec[] }>(`${base}/recommendations?status=open&limit=5`);

  const rows = em.data?.data ?? [];
  const kwh = rows.filter((r) => r.unit === "kWh").reduce((s, r) => s + (r.energy ?? 0), 0);
  const kg = em.data?.totals.kg_co2e ?? 0;
  const shares = footprintShares(rows);
  const period = t("last_days", { count: days });

  // the existing PATCH /api/v1/recommendations/{id}: done, or rejected with a reason
  async function close(id: string, body: { status: "done" } | { status: "rejected"; reason: string }, ok: string) {
    setBusy(id);
    try {
      await send(`/api/v1/recommendations/${id}`, "PATCH", body);
      toast(ok, "saved");
      recs.reload();
      return true;
    } catch (e) {
      toast(errorText(e), "error");
      return false;
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-display text-h2 font-medium text-brand-900">{t("title")}</h2>
        <RangePicker value={days} onChange={setDays} />
      </div>
      {em.error && <LoadError error={em.error} onRetry={em.reload} />}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t("tile_emissions")} loading={em.loading} unit={t("common:units.t_co2e")}
          value={<AnimatedNumber value={kg / 1000} format={(v) => f.num(v, 1)} />}
          hint={kwh ? `${period} · ${t("intensity_line", { value: f.num(kg / kwh, 2) })}` : period} />
        <StatTile label={t("tile_electricity")} loading={em.loading} unit={t("common:units.kWh")}
          value={<AnimatedNumber value={kwh} format={(v) => f.compact(v)} />} hint={period} />
        <StatTile label={t("tile_measured")} loading={em.loading}
          value={<AnimatedNumber value={shares?.measured ?? null} format={(v) => f.pct(v, 0)} />} hint={t("measured_hint")}
          footer={shares && (
            <div aria-hidden="true" className="flex h-1.5 overflow-hidden rounded-full bg-ink-100">
              {(["measured", "bill", "estimated", "simulated"] as const).filter((s) => shares[s] > 0).map((s) => (
                <span key={s} className={`fill-${s} block h-full`} style={{ width: `${shares[s] * 100}%` }} />
              ))}
            </div>
          )} />
        <StatTile label={t("tile_recommendations")} loading={recs.loading}
          value={<AnimatedNumber value={recs.data?.data.length ?? 0} format={(v) => f.num(v)} />} hint={t("open_fixes")} />
      </div>

      {em.loading ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {[0, 1].map((i) => (
            <Card key={i}><SkeletonGroup><Skeleton className="mb-4 h-4 w-48" /><Skeleton className="h-64 w-full sm:h-72" /></SkeletonGroup></Card>
          ))}
        </div>
      ) : rows.length === 0 ? (
        <EmptyState title={t("no_data")} body={t("no_data_body")} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card><EnergyOverTime rows={rows} /></Card>
          <Card><EnergyBySource rows={rows} units={em.data?.units.energy ?? {}} /></Card>
        </div>
      )}
      {fc.data && fc.data.data.length > 0 && (
        <Card><ForecastVsActual rows={fc.data.data} unit={fc.data.units.energy} /></Card>
      )}

      <Card title={t("top_fixes")} actions={<Link href={`/app/f/${factory.id}/assistant`} className="text-sm text-brand-800 underline underline-offset-4">{t("ask_assistant")}</Link>}>
        {recs.loading ? <SkeletonText lines={3} /> : !recs.data?.data.length ? (
          <p className="text-sm text-ink-600">{t("no_recommendations")}</p>
        ) : (
          <RecommendationList items={recs.data.data} canAct={factory.canEnergy} busy={busy}
            onDone={(id) => void close(id, { status: "done" }, t("fixes.done_toast"))}
            onReject={(id, reason) => close(id, { status: "rejected", reason }, t("fixes.rejected_toast"))} />
        )}
      </Card>
    </div>
  );
}
