"use client";

import { useTranslation } from "react-i18next";

export const RANGES = [7, 30, 90] as const;
export type RangeDays = (typeof RANGES)[number];

/** Date-range filter: one row above the charts it controls. */
export function RangePicker({ value, onChange }: { value: RangeDays; onChange: (v: RangeDays) => void }) {
  const { t } = useTranslation("common");
  return (
    <div role="group" aria-label={t("range.label")} className="inline-flex rounded-lg bg-white p-1 ring-1 ring-ink-200">
      {RANGES.map((d) => (
        <button key={d} type="button" onClick={() => onChange(d)} aria-pressed={value === d}
          className={`rounded-md px-3 py-1 text-sm ${value === d ? "bg-brand-700 text-white" : "text-ink-700 hover:bg-ink-100"}`}>
          {t("range.days", { count: d })}
        </button>
      ))}
    </div>
  );
}
