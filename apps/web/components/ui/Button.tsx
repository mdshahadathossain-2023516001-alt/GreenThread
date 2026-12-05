type Variant = "primary" | "secondary" | "danger" | "ghost";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-brand-700 text-white hover:bg-brand-800 disabled:bg-ink-300",
  secondary: "bg-white text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50 disabled:text-ink-400",
  danger: "bg-alert-600 text-white hover:bg-alert-700 disabled:bg-ink-300",
  ghost: "text-brand-800 hover:bg-brand-50 disabled:text-ink-400",
};

export function Button({ variant = "primary", className = "", ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...props}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
    />
  );
}
