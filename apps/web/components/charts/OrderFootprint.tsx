"use client";

import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useChartMotion } from "@/lib/motion/chart";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useFormat } from "@/lib/format";
import { DataTable } from "@/components/ui";
import { ChartFrame } from "./ChartFrame";
import { AXIS, GAP, GRID, OTHER, sourceColor } from "./palette";

// bucket: "line" (group = line name), "shared" (shared loads) or "lines" (all production lines, older passports)
export type FootprintRow = { group: string; bucket: "line" | "shared" | "lines"; energy_source: string; kg_co2e: number; energy: number | null; unit: string | null };

/** Order footprint: horizontal bars by line (and shared loads), stacked by energy source. */
export function OrderFootprint({ rows, unit }: { rows: FootprintRow[]; unit: string }) {
  const { t } = useTranslation("orders");
  const motion = useChartMotion();
  const f = useFormat();
  const groupName = useCallback(
    (r: FootprintRow) => (r.bucket === "shared" ? t("shared_loads") : r.bucket === "lines" ? t("production_lines") : r.group), [t]);
  const { data, sources } = useMemo(() => {
    const byGroup = new Map<string, Record<string, number | string>>();
    const set = new Set<string>();
    for (const r of rows) {
      set.add(r.energy_source);
      const label = groupName(r);
      const g = byGroup.get(label) ?? { group: label, total: 0 };
      g[r.energy_source] = ((g[r.energy_source] as number) ?? 0) + r.kg_co2e;
      g.total = (g.total as number) + r.kg_co2e;
      byGroup.set(label, g);
    }
    const order = ["grid_electricity", "natural_gas", "diesel", "solar", "lpg", "steam", "all"];
    return { data: [...byGroup.values()].sort((a, b) => (b.total as number) - (a.total as number)), sources: order.filter((s) => set.has(s)) };
  }, [rows, groupName]);
  const u = t(`common:units.${unit === "kg CO2e" ? "kg_co2e" : unit}`);
  const name = (s: string) => (s === "all" ? t("all_sources") : t(`common:sources.${s}`));
  const color = (s: string) => (s === "all" ? OTHER : sourceColor(s));

  return (
    <ChartFrame
      title={t("footprint_breakdown")}
      legend={sources.map((s) => ({ key: s, label: name(s), color: color(s) }))}
      table={
        <DataTable mobile="scroll"
          caption={t("footprint_breakdown")}
          rows={rows}
          rowKey={(r, i) => `${r.group}-${r.energy_source}-${i}`}
          columns={[
            { key: "g", header: t("line"), render: (r) => groupName(r) },
            { key: "s", header: t("source"), render: (r) => name(r.energy_source) },
            { key: "e", header: t("energy"), numeric: true, render: (r) => (r.energy == null ? "–" : `${f.num(r.energy)} ${t(`common:units.${r.unit}`)}`) },
            { key: "k", header: u, numeric: true, render: (r) => f.num(r.kg_co2e, 1) },
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 12, left: 4, bottom: 8 }}>
          <CartesianGrid stroke={GRID} horizontal={false} />
          <XAxis type="number" tickFormatter={(v) => f.compact(v)} tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={{ stroke: GRID }}
            height={40} label={{ value: u, position: "insideBottomRight", offset: 0, fill: AXIS, fontSize: 11 }} />
          <YAxis type="category" dataKey="group" tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={false} width={96} />
          <Tooltip formatter={(v, key) => [`${f.num(Number(v), 1)} ${u}`, name(String(key))]} />
          {sources.map((s, i) => (
            <Bar key={s} dataKey={s} stackId="kg" fill={color(s)} stroke={GAP} strokeWidth={1}
              radius={i === sources.length - 1 ? [0, 4, 4, 0] : 0} {...motion} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}
