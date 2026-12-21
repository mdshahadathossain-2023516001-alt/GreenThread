/** A small monospace annotation beside content (LINE 03 / SEWING, kWh 1,842,
 *  SHA-256 4f2a…), for the precision of an audit document. Hashes, IDs and codes
 *  passed in stay in Latin digits; Bangla text in it uses the Bangla font. */
export function LedgerLabel({ children, as: Tag = "span", className = "" }: {
  children: React.ReactNode; as?: "span" | "p" | "div"; className?: string;
}) {
  return <Tag className={`ledger text-ink-500 ${className}`}>{children}</Tag>;
}
