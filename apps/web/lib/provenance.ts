// The provenance rule made visible (docs/greenthread-frontend-plan.md, "Provenance
// styles"): measured, bill, AI-estimated and simulated values look different
// everywhere, in badges, chart lines and thread lines. Never by colour alone:
// each source type also has a line pattern, and badges always carry a text label.
// Colours are the CSS variables in app/globals.css, which read tailwind.config.ts.
import type { SourceType } from "./figure";

export type LinePattern = "solid" | "dashed" | "dotted";

export type ProvenanceStyle = {
  /** stroke colour for SVG lines (a CSS variable) */
  stroke: string;
  /** line pattern; "dashed" is the running stitch of anything estimated */
  pattern: LinePattern;
  /** SVG stroke-dasharray in px (with non-scaling strokes), or null for solid */
  dash: string | null;
  /** badges: solid fill for data from a meter or bill, outline for estimates and demo data */
  badge: "solid" | "outline";
};

export const PROVENANCE: Record<SourceType, ProvenanceStyle> = {
  measured: { stroke: "var(--gt-prov-measured)", pattern: "solid", dash: null, badge: "solid" },
  bill: { stroke: "var(--gt-prov-bill)", pattern: "solid", dash: null, badge: "solid" },
  estimated: { stroke: "var(--gt-prov-estimated)", pattern: "dashed", dash: "6 4", badge: "outline" },
  simulated: { stroke: "var(--gt-prov-simulated)", pattern: "dotted", dash: "0.1 4", badge: "outline" },
};

export function provenanceStyle(source: SourceType | null | undefined): ProvenanceStyle {
  return PROVENANCE[source ?? "measured"] ?? PROVENANCE.measured;
}
