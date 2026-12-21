import { LedgerLabel } from "./LedgerLabel";

/** White card on the cotton page: a hairline edge, no heavy shadow. `ledger` puts a
 *  small monospace label above the title (e.g. "LINE 03 / SEWING"). */
export function Card({ title, ledger, actions, children, className = "" }: {
  title?: React.ReactNode; ledger?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <section className={`min-w-0 rounded-card border border-ink-200 bg-white p-4 sm:p-5 ${className}`}>
      {(title || actions || ledger) && (
        <header className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            {ledger && <LedgerLabel as="p" className="mb-0.5">{ledger}</LedgerLabel>}
            {title && <h2 className="text-base font-semibold text-ink-900">{title}</h2>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}
