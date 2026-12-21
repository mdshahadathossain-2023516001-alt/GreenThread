import { Spinner } from "./Spinner";
import { FOCUS, PRESS } from "./styles";

type Variant = "primary" | "secondary" | "danger" | "ghost";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-brand-700 text-white hover:bg-brand-800 disabled:bg-ink-300 disabled:text-white",
  secondary: "bg-white text-brand-800 border border-ink-200 hover:border-brand-500 hover:bg-brand-50 disabled:border-ink-200 disabled:bg-white disabled:text-ink-400",
  danger: "bg-alert-600 text-white hover:bg-alert-700 disabled:bg-ink-300",
  ghost: "text-brand-800 hover:bg-brand-50 disabled:bg-transparent disabled:text-ink-400",
};

/** Buttons. `loading` disables the button, marks it busy and shows a spinner beside
 *  its label (the label stays, so the button keeps its width in any language). */
export function Button({ variant = "primary", loading = false, className = "", disabled, children, ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean }) {
  return (
    <button
      {...props}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-card px-4 text-sm font-medium ${PRESS} ${FOCUS} disabled:cursor-not-allowed disabled:active:translate-y-0 ${VARIANTS[variant]} ${className}`}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}
