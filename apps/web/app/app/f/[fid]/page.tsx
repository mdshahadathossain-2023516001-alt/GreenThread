"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EnergyBySource } from "@/components/charts/EnergyBySource";
import { EnergyOverTime, type EmissionRow } from "@/components/charts/EnergyOverTime";
import { ForecastVsActual, type ForecastRow } from "@/components/charts/ForecastVsActual";
import { useFactory } from "@/components/app/FactoryContext";
import { RangePicker, type RangeDays } from "@/components/app/RangePicker";
import { Loading, LoadError } from "@/components/app/Status";
import { Badge, Card, EmptyState, StatTile } from "@/components/ui";
import { useApi } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Emissions = { data: EmissionRow[]; totals: { kg_co2e: number }; units: { energy: Record<string, string> } };
type Rec = { id: string; type: string; title: string; saving_bdt: number | null; saving_kg_co2e: number | null; confidence: number | null; rank: number | null };

function dayStart(offsetDays: number) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString();
}

export default function Dashboard() {
  const { t } = useTranslation("dashboard");
  const f = useFormat();
  const factory = useFactory();
  const [days, setDays] = useState<RangeDays>(30);
  const base = `/api/v1/factories/${factory.id}`;
  const em = useApi<Emissions>(`${base}/emissions?from=${dayStart(-days)}&to=${dayStart(1)}&group=line,source,day`);
  const fc = useApi<{ data: ForecastRow[]; units: { energy: string } }>(
    factory.role === "merchandiser" ? null : `${base}/forecasts?from=${dayStart(-3)}&to=${dayStart(2)}`);
  const recs = useApi<{ data: Rec[] }>(`${base}/recommendations?status=open&limit=5`);

  const rows = em.data?.data ?? [];
  const kwh = rows.filter((r) => r.unit === "kWh").reduce((s, r) => s + (r.energy ?? 0), 0);
  const kg = em.data?.totals.kg_co2e ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <RangePicker value={days} onChange={setDays} />
      </div>
      {em.error && <LoadError error={em.error} onRetry={em.reload} />}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t("tile_emissions")} value={em.loading ? "…" : f.num(kg / 1000, 1)} unit={t("common:units.t_co2e")} hint={t("last_days", { count: days })} />
        <StatTile label={t("tile_electricity")} value={em.loading ? "…" : f.compact(kwh)} unit={t("common:units.kWh")} hint={t("last_days", { count: days })} />
        <StatTile label={t("tile_intensity")} value={em.loading || !kwh ? "–" : f.num(kg / kwh, 2)} unit={t("kg_per_kwh")} hint={t("intensity_hint")} />
        <StatTile label={t("tile_recommendations")} value={recs.loading ? "…" : f.num(recs.data?.data.length ?? 0)} hint={t("open_fixes")} />
      </div>
      {em.loading ? <Loading /> : rows.length === 0 ? (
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
      <Card title={t("top_fixes")} actions={<Link href={`/app/f/${factory.id}/assistant`} className="text-sm text-brand-800 underline">{t("ask_assistant")}</Link>}>
        {recs.loading ? <Loading /> : !recs.data?.data.length ? (
          <p className="text-sm text-ink-600">{t("no_recommendations")}</p>
        ) : (
          <ol className="divide-y divide-ink-100">
            {recs.data.data.map((r, i) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span className="text-sm text-ink-900"><span className="mr-2 text-ink-500">{f.num(i + 1)}.</span>{t(`rec_titles.${r.type}`, { defaultValue: r.title })}</span>
                <span className="flex items-center gap-2 text-sm text-ink-700">
                  {f.num(r.saving_bdt)} {t("bdt_per_year")}
                  <Badge tone="good">{f.num(r.saving_kg_co2e)} {t("common:units.kg_co2e")}</Badge>
                </span>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
