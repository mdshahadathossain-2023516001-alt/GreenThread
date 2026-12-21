"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useChartMotion } from "@/lib/motion/chart";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useFormat } from "@/lib/format";
import { DataTable } from "@/components/ui";
import { ChartFrame } from "./ChartFrame";
import { AXIS, GAP, GRID, sourceColor } from "./palette";
import type { EmissionRow } from "./EnergyOverTime";

/** Energy by source: stacked bar per day. Stacked in kg CO2e (one unit); the
 *  tooltip and table give each source's energy in its own unit (kWh, m3, L). */
export function EnergyBySource({ rows, units }: { rows: EmissionRow[]; units: Record<string, string> }) {
  const { t } = useTranslation("dashboard");
  const motion = useChartMotion();
  const f = useFormat();
  const { data, sources } = useMemo(() => {
    const byDay = new Map<string, Record<string, number | string>>();
    const set = new Set<string>();
    for (const r of rows) {
      if (!r.bucket_start || !r.energy_source) continue;
      set.add(r.energy_source);
      const d = byDay.get(r.bucket_start) ?? { day: r.bucket_start };
      d[r.energy_source] = ((d[r.energy_source] as number) ?? 0) + (r.kg_co2e ?? 0);
      d[`${r.energy_source}__energy`] = ((d[`${r.energy_source}__energy`] as number) ?? 0) + (r.energy ?? 0);
      byDay.set(r.bucket_start, d);
    }
    const order = ["grid_electricity", "natural_gas", "diesel", "solar", "lpg", "steam"];
    return { data: [...byDay.values()].sort((a, b) => String(a.day).localeCompare(String(b.day))), sources: order.filter((s) => set.has(s)) };
  }, [rows]);
  const kg = t("common:units.kg_co2e");
  const name = (s: string) => t(`common:sources.${s}`);
  const unitOf = (s: string) => t(`common:units.${units[s] ?? "kWh"}`);

  return (
    <ChartFrame
      title={t("energy_by_source")}
      legend={sources.map((s) => ({ key: s, label: name(s), color: sourceColor(s) }))}
      table={
        <DataTable mobile="scroll"
          caption={t("energy_by_source")}
          rows={data}
          rowKey={(r) => String(r.day)}
          columns={[
            { key: "day", header: t("common:day"), render: (r) => f.date(String(r.day)) },
            ...sources.flatMap((s) => [
              { key: `${s}e`, header: `${name(s)} (${unitOf(s)})`, numeric: true, render: (r: Record<string, number | string>) => f.num(r[`${s}__energy`] as number) },
              { key: s, header: `${name(s)} (${kg})`, numeric: true, render: (r: Record<string, number | string>) => f.num(r[s] as number) },
            ]),
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="day" tickFormatter={(v) => f.date(v)} tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={24} />
          <YAxis tickFormatter={(v) => f.compact(v)} tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={false} width={48}
            label={{ value: kg, angle: -90, position: "insideLeft", fill: AXIS, fontSize: 11 }} />
          <Tooltip
            formatter={(v, k, item) => {
              const key = String(k);
              const energy = (item?.payload as Record<string, number>)?.[`${key}__energy`];
              return [`${f.num(Number(v))} ${kg} · ${f.num(energy)} ${unitOf(key)}`, name(key)];
            }}
            labelFormatter={(v) => f.date(String(v), { weekday: "short", day: "numeric", month: "short" })}
          />
          {sources.map((s, i) => (
            <Bar key={s} dataKey={s} stackId="kg" fill={sourceColor(s)} stroke={GAP} strokeWidth={1}
              radius={i === sources.length - 1 ? [4, 4, 0, 0] : 0} {...motion} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}
