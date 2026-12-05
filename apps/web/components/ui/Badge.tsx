const TONES = {
  neutral: "bg-ink-100 text-ink-700",
  good: "bg-brand-50 text-brand-700 ring-1 ring-brand-200",
  warn: "bg-accent-50 text-accent-700 ring-1 ring-accent-100",
  alert: "bg-alert-50 text-alert-700 ring-1 ring-alert-100",
} as const;

// Status badges always carry a word (and an icon), never colour alone.
const ICON = { neutral: "•", good: "✓", warn: "!", alert: "✕" } as const;

export function Badge({ tone = "neutral", children }: { tone?: keyof typeof TONES; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${TONES[tone]}`}>
      <span aria-hidden>{ICON[tone]}</span>
      {children}
    </span>
  );
}
