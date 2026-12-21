"use client";

import { useTranslation } from "react-i18next";
import type { SourceType } from "@/lib/figure";
import { useFormat } from "@/lib/format";
import { ProvenanceTag } from "./ProvenanceTag";

/** ProvenanceTag with its label translated: "Measured", "From bill",
 *  "AI-estimated · 87%", "Simulated (demo)". */
export function ProvenanceBadge({ source, confidence, className = "" }: {
  source: SourceType; confidence?: number | null; className?: string;
}) {
  const { t } = useTranslation("common");
  const f = useFormat();
  const label = source === "estimated" && confidence != null
    ? t("provenance.estimated_confidence", { pct: f.pct(confidence, 0) })
    : t(`provenance.${source}`);
  return <ProvenanceTag source={source} label={label} className={className} />;
}
