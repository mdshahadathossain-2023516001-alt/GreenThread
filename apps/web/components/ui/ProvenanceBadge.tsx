"use client";

import { useTranslation } from "react-i18next";
import type { SourceType } from "@/lib/figure";
import { useFormat } from "@/lib/format";
import { provenanceStyle } from "@/lib/provenance";

const LOOK: Record<SourceType, string> = {
  measured: "bg-brand-600 text-white border border-brand-600",
  bill: "bg-ink-600 text-white border border-ink-600",
  estimated: "bg-white text-ink-700 border border-dashed border-ink-400",
  simulated: "bg-white text-ink-700 border border-dotted border-ink-400",
};

/** Where a value comes from: "Measured", "From bill", "AI-estimated · 87%",
 *  "Simulated (demo)". Solid for meter and bill data, a dashed outline for AI
 *  estimates, dotted for demo data, each with a small line in the same pattern as
 *  the chart and thread lines, and always a text label: never colour alone. */
export function ProvenanceBadge({ source, confidence, className = "" }: {
  source: SourceType; confidence?: number | null; className?: string;
}) {
  const { t } = useTranslation("common");
  const f = useFormat();
  const style = provenanceStyle(source);
  const text = source === "estimated" && confidence != null
    ? t("provenance.estimated_confidence", { pct: f.pct(confidence, 0) })
    : t(`provenance.${source}`);
  const onDark = source === "measured" || source === "bill";
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${LOOK[source]} ${className}`}>
      <svg aria-hidden="true" width="14" height="6" viewBox="0 0 14 6" className="shrink-0">
        <line x1="1" y1="3" x2="13" y2="3" stroke={onDark ? "currentColor" : style.stroke} strokeWidth="1.5" strokeLinecap="round"
          strokeDasharray={style.dash ?? undefined} />
      </svg>
      {text}
    </span>
  );
}
