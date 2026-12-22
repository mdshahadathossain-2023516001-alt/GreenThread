/** A small spinning ring for buttons and fields that are busy. Decorative: the
 *  busy control carries aria-busy and keeps its text. Stops under reduced motion. */
export function Spinner({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`inline-block size-4 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent ${className}`} />;
}
