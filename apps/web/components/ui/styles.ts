// Shared class strings for the UI kit (docs/greenthread-frontend-plan.md, "Components").
// Focus rings use brand green: saffron is reserved for verified, saved and selected,
// and it is too light on white for a focus indicator (WCAG 1.4.11 needs 3:1).

/** Visible keyboard focus, never shown for mouse clicks. */
export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500";

/** Pressing: a 1 px settle (transform only, so nothing around it moves). */
export const PRESS = "transition-[color,background-color,border-color,transform] duration-[var(--gt-dur-hover)] ease-[var(--gt-ease-out)] active:translate-y-px";

/** Text inputs and selects: 8 px radius, hairline border, 16 px text (no zoom on iOS). */
export const FIELD = `block w-full min-h-10 rounded-card border bg-white px-3 py-2 text-base text-ink-900 placeholder:text-ink-400 transition-colors hover:border-ink-400 focus-visible:border-brand-500 ${FOCUS} disabled:cursor-not-allowed disabled:bg-ink-50 disabled:text-ink-500 disabled:hover:border-ink-300`;

export const FIELD_BORDER = { normal: "border-ink-300", invalid: "border-alert-500" } as const;

/** Small field label and the line of help or error text under a field. */
export const LABEL = "block text-sm font-medium text-ink-800";
export const HELP = "mt-1 text-xs text-ink-600";
export const ERROR = "mt-1 text-xs font-medium text-alert-700";
