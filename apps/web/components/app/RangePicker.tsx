"use client";

import { useTranslation } from "react-i18next";
import { FOCUS } from "@/components/ui/styles";

export const RANGES = [7, 30, 90] as const;
export type RangeDays = (typeof RANGES)[number];

/** Date-range filter: one row above the charts it controls. */
export function RangePicker({ value, onChange }: { value: RangeDays; onChange: (v: RangeDays) => void }) {
  const { t } = useTranslation("common");
  return (
    <div role="group" aria-label={t("range.label")} className="inline-flex rounded-card border border-ink-200 bg-white p-0.5">
      {RANGES.map((d) => (
        <button key={d} type="button" onClick={() => onChange(d)} aria-pressed={value === d}
          className={`min-h-9 rounded-[6px] px-3 text-sm transition-colors ${FOCUS} ${value === d ? "bg-brand-700 font-medium text-white" : "text-ink-700 hover:bg-cotton"}`}>
          {t("range.days", { count: d })}
        </button>
      ))}
    </div>
  );
}
