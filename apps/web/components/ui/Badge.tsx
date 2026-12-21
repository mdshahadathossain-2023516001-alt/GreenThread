// Status badges always carry a word and an icon, never colour alone.
//   good      done, OK                      solid green
//   verified  approved, published, saved    saffron: the only place saffron appears
//   warn      pending, not yet approved     dashed outline: the "running stitch"
//   alert     error, rejected               red
//   neutral   everything else               grey
const TONES = {
  neutral: "bg-ink-100 text-ink-700",
  good: "bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200",
  verified: "bg-accent-50 text-accent-700 ring-1 ring-inset ring-accent-500",
  warn: "bg-white text-ink-700 border border-dashed border-ink-400",
  alert: "bg-alert-50 text-alert-700 ring-1 ring-inset ring-alert-100",
} as const;

const ICON = { neutral: "•", good: "✓", verified: "✓", warn: "!", alert: "✕" } as const;

export type BadgeTone = keyof typeof TONES;

export function Badge({ tone = "neutral", children, className = "" }: { tone?: BadgeTone; children: React.ReactNode; className?: string }) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${TONES[tone]} ${className}`}>
      <span aria-hidden="true">{ICON[tone]}</span>
      {children}
    </span>
  );
}
