"use client";

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChartMotion } from "@/lib/motion/chart";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useFormat } from "@/lib/format";
import { DataTable } from "@/components/ui";
import { ChartFrame } from "./ChartFrame";
import { AXIS, colorsFor, GRID } from "./palette";

export type EmissionRow = {
  bucket_start: string | null; line_id: string | null; line_name: string | null; energy_source: string | null; unit: string | null;
  energy: number | null; kg_co2e: number | null;
};

/** Energy and CO2e over time, one line per production line (line chart). */
export function EnergyOverTime({ rows }: { rows: EmissionRow[] }) {
  const { t } = useTranslation("dashboard");
  const motion = useChartMotion();
  const f = useFormat();
  const [metric, setMetric] = useState<"kg_co2e" | "kwh">("kg_co2e");
  // series are keyed by line id ("shared" for loads without a line) so colours
  // follow the line, not its translated label
  const { data, lines, colors, label } = useMemo(() => {
    const byDay = new Map<string, Record<string, number | string>>();
    const names = new Map<string, string>();
    for (const r of rows) {
      if (!r.bucket_start) continue;
      const v = metric === "kg_co2e" ? r.kg_co2e : r.unit === "kWh" ? r.energy : null;
      if (v == null) continue;
      const key = r.line_id ?? "shared";
      names.set(key, r.line_id ? r.line_name ?? key : t("shared_loads"));
      const d = byDay.get(r.bucket_start) ?? { day: r.bucket_start };
      d[key] = ((d[key] as number) ?? 0) + v;
      byDay.set(r.bucket_start, d);
    }
    const keys = [...names.keys()].sort((a, b) => (a === "shared" ? 1 : b === "shared" ? -1 : names.get(a)!.localeCompare(names.get(b)!)));
    return {
      data: [...byDay.values()].sort((a, b) => String(a.day).localeCompare(String(b.day))),
      lines: keys,
      colors: colorsFor([...names.keys()]),
      label: (k: string) => names.get(k) ?? k,
    };
  }, [rows, metric, t]);
  const unit = metric === "kg_co2e" ? t("common:units.kg_co2e") : t("common:units.kWh");

  return (
    <ChartFrame
      title={t("energy_over_time")}
      legend={lines.map((l) => ({ key: l, label: label(l), color: colors[l] }))}
      note={metric === "kwh" ? t("kwh_note") : undefined}
      table={
        <DataTable mobile="scroll"
          caption={t("energy_over_time")}
          rows={data}
          rowKey={(r) => String(r.day)}
          columns={[
            { key: "day", header: t("common:day"), render: (r) => f.date(String(r.day)) },
            ...lines.map((l) => ({ key: l, header: `${label(l)} (${unit})`, numeric: true, render: (r: Record<string, number | string>) => f.num(r[l] as number) })),
          ]}
        />
      }
    >
      <div className="mb-2 flex gap-1" role="group" aria-label={t("metric")}>
        {(["kg_co2e", "kwh"] as const).map((m) => (
          <button key={m} type="button" onClick={() => setMetric(m)} aria-pressed={metric === m}
            className={`rounded-md px-2 py-1 text-xs font-medium ${metric === m ? "bg-brand-700 text-white" : "text-heading-2 ring-1 ring-edge-brand"}`}>
            {m === "kg_co2e" ? t("common:units.kg_co2e") : t("electricity_kwh")}
          </button>
        ))}
      </div>
      <ResponsiveContainer width="100%" height="85%">
        <LineChart data={data} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="day" tickFormatter={(v) => f.date(v)} tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={24} />
          <YAxis tickFormatter={(v) => f.compact(v)} tick={{ fill: AXIS, fontSize: 11 }} tickLine={false} axisLine={false} width={48}
            label={{ value: unit, angle: -90, position: "insideLeft", fill: AXIS, fontSize: 11 }} />
          <Tooltip formatter={(v, name) => [`${f.num(Number(v))} ${unit}`, label(String(name))]} labelFormatter={(v) => f.date(String(v), { weekday: "short", day: "numeric", month: "short" })} />
          {lines.map((l) => (
            <Line key={l} name={l} type="monotone" dataKey={l} stroke={colors[l]} strokeWidth={2} dot={false} activeDot={{ r: 4 }} {...motion} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}
