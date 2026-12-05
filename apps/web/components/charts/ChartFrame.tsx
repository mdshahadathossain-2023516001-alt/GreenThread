"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";

export type LegendItem = { key: string; label: string; color: string; dashed?: boolean; area?: boolean };

/** Title, legend (always, for two or more series), the chart, and a table view. */
export function ChartFrame({ title, legend, table, children, note }: {
  title: string; legend?: LegendItem[]; table: React.ReactNode; children: React.ReactNode; note?: string;
}) {
  const { t } = useTranslation("common");
  const [showTable, setShowTable] = useState(false);
  return (
    <figure className="min-w-0">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <figcaption className="text-base font-semibold text-ink-900">{title}</figcaption>
        <button type="button" onClick={() => setShowTable((v) => !v)} aria-pressed={showTable}
          className="rounded-md px-2 py-1 text-xs font-medium text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50">
          {showTable ? t("chart.show_chart") : t("chart.show_table")}
        </button>
      </div>
      {legend && legend.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-700">
          {legend.map((l) => (
            <li key={l.key} className="flex items-center gap-1.5">
              <svg width="16" height="10" aria-hidden>
                {l.area ? <rect x="0" y="0" width="16" height="10" rx="2" fill={l.color} fillOpacity="0.25" stroke={l.color} strokeOpacity="0.5" />
                  : <line x1="0" y1="5" x2="16" y2="5" stroke={l.color} strokeWidth="3" strokeDasharray={l.dashed ? "4 3" : undefined} />}
              </svg>
              {l.label}
            </li>
          ))}
        </ul>
      )}
      {showTable ? table : <div className="h-64 w-full sm:h-72">{children}</div>}
      {note && <p className="mt-2 text-xs text-ink-500">{note}</p>}
    </figure>
  );
}
