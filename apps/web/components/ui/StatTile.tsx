import { LedgerLabel } from "./LedgerLabel";
import { Skeleton, SkeletonGroup } from "./Skeleton";

/** One headline figure. `value` is a formatted string or an <AnimatedNumber>;
 *  `loading` shows a placeholder of the same height. No fixed width, so Bangla
 *  labels wrap instead of overflowing. */
export function StatTile({ label, value, unit, hint, ledger, footer, tone = "default", loading = false }: {
  label: string; value: React.ReactNode; unit?: string; hint?: string; ledger?: React.ReactNode;
  /** under the hint, e.g. a small provenance bar */
  footer?: React.ReactNode;
  tone?: "default" | "good" | "alert"; loading?: boolean;
}) {
  const toneClass = tone === "good" ? "text-brand-700" : tone === "alert" ? "text-alert-600" : "text-ink-900";
  return (
    <div className="min-w-0 rounded-card border border-ink-200 bg-white p-4">
      {ledger && <LedgerLabel as="p" className="mb-0.5">{ledger}</LedgerLabel>}
      <p className="text-sm text-ink-600">{label}</p>
      {loading ? (
        <SkeletonGroup className="mt-1 flex h-8 items-center"><Skeleton className="h-6 w-20" /></SkeletonGroup>
      ) : (
        <p className={`mt-1 text-2xl font-semibold tabular-nums ${toneClass}`}>
          {value}
          {unit && <span className="ml-1 text-sm font-normal text-ink-500">{unit}</span>}
        </p>
      )}
      {hint && <p className="mt-1 text-xs text-ink-500">{hint}</p>}
      {footer && !loading && <div className="mt-2">{footer}</div>}
    </div>
  );
}
