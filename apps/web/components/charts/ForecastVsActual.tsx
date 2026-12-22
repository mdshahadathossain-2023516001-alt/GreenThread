"use client";

import { useTranslation } from "react-i18next";
import { useChartMotion } from "@/lib/motion/chart";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useFormat } from "@/lib/format";
import { DataTable } from "@/components/ui";
import { ChartFrame } from "./ChartFrame";
import { AXIS, GRID, SERIES } from "./palette";

export type ForecastRow = { hour: string; forecast_kwh: number | null; lower_kwh: number | null; upper_kwh: number | null; actual_kwh: number | null };

/** Forecast vs actual: forecast dashed (with its 80% band), actual solid. */
export function ForecastVsActual({ rows, unit }: { rows: ForecastRow[]; unit: string }) {
  const { t } = useTranslation("dashboard");
  const motion = useChartMotion();
  const f = useFormat();
  const data = rows.map((r) => ({ ...r, band: r.lower_kwh != null && r.upper_kwh != null ? [r.lower_kwh, r.upper_kwh] : null }));
  const now = new Date().toISOString();
  const u = t(`common:units.${unit}`);
  return (
    <ChartFrame
      title={t("forecast_vs_actual")}
      legend={[
        { key: "actual", label: t("actual"), color: SERIES[0] },
        { key: "forecast", label: t("forecast"), color: SERIES[1], dashed: true },
      ]}
      note={t("forecast_note")}
      table={
        <DataTable mobile="scroll"
          caption={t("forecast_vs_actual")}
          rows={rows}
          rowKey={(r) => r.hour}
          columns={[
            { key: "hour", header: t("common:time"), render: (r) => f.dateTime(r.hour) },
            { key: "a", header: `${t("actual")} (${u})`, numeric: true, render: (r) => f.num(r.actual_kwh, 1) },
            { key: "f", header: `${t("forecast")} (${u})`, numeric: true, render: (r) => f.num(r.forecast_kwh, 1) },
            { key: "b", header: t("band"), numeric: true, render: (r) => (r.lower_kwh == null ? "–" : `${f.num(r.lower_kwh)}–${f.num(r.upper_kwh)}`) },
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 20, right: 8, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="hour" tickFormatter={(v) => f.dateTime(v)} tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={40} />
          <YAxis tickFormatter={(v) => f.compact(v)} tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={false} width={48}
            label={{ value: u, angle: -90, position: "insideLeft", fill: AXIS, fontSize: 11 }} />
          <Tooltip
            formatter={(v, key) =>
              key === "band" ? [`${f.num((v as unknown as number[])[0])}–${f.num((v as unknown as number[])[1])} ${u}`, t("band")]
                : [`${f.num(Number(v), 1)} ${u}`, key === "actual_kwh" ? t("actual") : t("forecast")]}
            labelFormatter={(v) => f.dateTime(String(v))}
          />
          <Area dataKey="band" stroke="none" fill={SERIES[1]} fillOpacity={0.12} {...motion} connectNulls />
          <Line dataKey="forecast_kwh" stroke={SERIES[1]} strokeWidth={2} strokeDasharray="5 4" dot={false} {...motion} connectNulls />
          <Line dataKey="actual_kwh" stroke={SERIES[0]} strokeWidth={2} dot={false} {...motion} />
          <ReferenceLine x={data.find((d) => d.hour >= now)?.hour} stroke={AXIS} strokeDasharray="2 3" label={{ value: t("now"), fill: AXIS, fontSize: 11, position: "top" }} />
        </ComposedChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}
