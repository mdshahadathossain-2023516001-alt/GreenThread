export function StatTile({ label, value, unit, hint, tone = "default" }: {
  label: string; value: string; unit?: string; hint?: string; tone?: "default" | "good" | "alert";
}) {
  const toneClass = tone === "good" ? "text-brand-700" : tone === "alert" ? "text-alert-600" : "text-ink-900";
  return (
    <div className="rounded-xl border border-ink-200 bg-white p-4 shadow-sm">
      <p className="text-sm text-ink-600">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${toneClass}`}>
        {value}
        {unit && <span className="ml-1 text-sm font-normal text-ink-500">{unit}</span>}
      </p>
      {hint && <p className="mt-1 text-xs text-ink-500">{hint}</p>}
    </div>
  );
}
