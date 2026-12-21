"use client";

import { useTranslation } from "react-i18next";
import { useChartMotion } from "@/lib/motion/chart";
import { Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useFormat } from "@/lib/format";
import { DataTable } from "@/components/ui";
import { ChartFrame } from "./ChartFrame";
import { AXIS, GRID, PEAK, SERIES, TARIFF } from "./palette";

export type ScheduleProfile = {
  start: string; slot_minutes: number; base_kw: number[]; before_kw: number[]; after_kw: number[]; peak_window: [string, string];
};

/** Stacked area of kW per 15-minute slot (fixed load + flexible jobs), peak marked. */
export function ScheduleChart({ profile, which }: { profile: ScheduleProfile; which: "before" | "after" }) {
  const { t } = useTranslation("scheduler");
  const motion = useChartMotion();
  const f = useFormat();
  const total = which === "before" ? profile.before_kw : profile.after_kw;
  const start = new Date(profile.start).getTime();
  const data = total.map((v, i) => ({
    ts: new Date(start + i * profile.slot_minutes * 60_000).toISOString(),
    base: profile.base_kw[i],
    flexible: Math.max(0, v - profile.base_kw[i]),
    total: v,
  }));
  const peak = Math.max(...total);
  // before and after share one y-scale so the two charts compare honestly
  const top = Math.ceil(Math.max(...profile.before_kw, ...profile.after_kw) * 1.08);
  const kw = t("common:units.kW");
  const slotOf = (hhmm: string) => Math.min(data.length - 1, Math.floor((Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))) / profile.slot_minutes));
  const [ps, pe] = profile.peak_window.map(slotOf);
  const title = which === "before" ? t("chart_before") : t("chart_after");

  return (
    <ChartFrame
      title={title}
      legend={[
        { key: "base", label: t("fixed_load"), color: SERIES[0] },
        { key: "flexible", label: t("flexible_jobs"), color: SERIES[1] },
        { key: "tariff", label: t("tariff_peak"), color: TARIFF, area: true },
        { key: "peak", label: t("peak_label", { kw: f.num(peak, 0) }), color: PEAK, dashed: true },
      ]}
      table={
        <DataTable mobile="scroll"
          caption={title}
          rows={data}
          rowKey={(r) => r.ts}
          columns={[
            { key: "ts", header: t("common:time"), render: (r) => f.time(r.ts) },
            { key: "b", header: `${t("fixed_load")} (${kw})`, numeric: true, render: (r) => f.num(r.base, 1) },
            { key: "x", header: `${t("flexible_jobs")} (${kw})`, numeric: true, render: (r) => f.num(r.flexible, 1) },
            { key: "t", header: `${t("total")} (${kw})`, numeric: true, render: (r) => f.num(r.total, 1) },
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 16, right: 8, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="ts" tickFormatter={(v) => f.time(v)} tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={32} />
          <YAxis domain={[0, top]} tickFormatter={(v) => f.compact(v)} tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={false} width={44}
            label={{ value: kw, angle: -90, position: "insideLeft", fill: AXIS, fontSize: 11 }} />
          <Tooltip
            formatter={(v, key) => [`${f.num(Number(v), 1)} ${kw}`, key === "base" ? t("fixed_load") : t("flexible_jobs")]}
            labelFormatter={(v) => f.time(String(v))}
          />
          {ps < pe && (
            <ReferenceArea x1={data[ps]?.ts} x2={data[pe]?.ts} fill={TARIFF} fillOpacity={0.1} />
          )}
          <Area type="stepAfter" dataKey="base" stackId="kw" stroke={SERIES[0]} strokeWidth={2} fill={SERIES[0]} fillOpacity={0.25} {...motion} />
          <Area type="stepAfter" dataKey="flexible" stackId="kw" stroke={SERIES[1]} strokeWidth={2} fill={SERIES[1]} fillOpacity={0.45} {...motion} />
          <ReferenceLine y={peak} stroke={PEAK} strokeDasharray="4 3"
            label={{ value: t("peak_label", { kw: f.num(peak, 0) }), position: "insideTopLeft", fill: PEAK, fontSize: 11 }} />
        </AreaChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}
