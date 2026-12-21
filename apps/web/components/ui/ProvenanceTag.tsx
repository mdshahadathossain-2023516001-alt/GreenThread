import type { SourceType } from "@/lib/figure";
import { provenanceStyle } from "@/lib/provenance";

const LOOK: Record<SourceType, string> = {
  measured: "bg-brand-600 text-white border border-brand-600",
  bill: "bg-ink-600 text-white border border-ink-600",
  estimated: "bg-surface text-fg-3 border border-dashed border-line-heavy",
  simulated: "bg-surface text-fg-3 border border-dotted border-line-heavy",
};

/** Where a value comes from, drawn the same way everywhere: solid for meter and bill
 *  data, a dashed outline for AI estimates, dotted for demo data, each with a small
 *  line in the same pattern as the chart and thread lines, and always a text label:
 *  never colour alone. Server-safe; the caller passes the translated label
 *  (ProvenanceBadge does that in client components). */
export function ProvenanceTag({ source, label, title, className = "" }: {
  source: SourceType; label: React.ReactNode; title?: string; className?: string;
}) {
  const style = provenanceStyle(source);
  const onDark = source === "measured" || source === "bill";
  return (
    <span title={title} className={`inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${LOOK[source]} ${className}`}>
      <svg aria-hidden="true" width="14" height="6" viewBox="0 0 14 6" className="shrink-0">
        <line x1="1" y1="3" x2="13" y2="3" stroke={onDark ? "currentColor" : style.stroke} strokeWidth="1.5" strokeLinecap="round"
          strokeDasharray={style.dash ?? undefined} />
      </svg>
      {label}
    </span>
  );
}
