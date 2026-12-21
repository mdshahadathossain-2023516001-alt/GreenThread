// Status badges always carry a word and an icon, never colour alone.
//   good      done, OK                      solid green
//   verified  approved, published, saved    saffron: the only place saffron appears
//   warn      pending, not yet approved     dashed outline: the "running stitch"
//   alert     error, rejected               red
//   neutral   everything else               grey
const TONES = {
  neutral: "bg-sunken text-fg-3",
  good: "bg-tint-brand text-link ring-1 ring-inset ring-edge-brand",
  verified: "bg-tint-accent text-on-accent ring-1 ring-inset ring-accent-500",
  warn: "bg-surface text-fg-3 border border-dashed border-line-heavy",
  alert: "bg-tint-alert text-on-alert ring-1 ring-inset ring-edge-alert",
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
