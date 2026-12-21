"use client";

import { useId } from "react";
import { Spinner } from "./Spinner";
import { ERROR, HELP, LABEL } from "./styles";

/** Label, control, hint and error for one form field. The control gets its id and
 *  aria-describedby from `children(ids)`; the error is announced (role=alert) and
 *  also shown with a "!" mark, never by colour alone. */
export function Field({ label, hint, error, loading = false, className = "", children }: {
  label: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; loading?: boolean; className?: string;
  children: (ids: { id: string; describedBy: string | undefined; invalid: boolean }) => React.ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className={`min-w-0 ${className}`}>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <div className="relative mt-1">
        {children({ id, describedBy, invalid: Boolean(error) })}
        {loading && <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-ink-500"><Spinner /></span>}
      </div>
      {hint && <p id={hintId} className={HELP}>{hint}</p>}
      {error && <p id={errorId} role="alert" className={ERROR}><span aria-hidden="true">! </span>{error}</p>}
    </div>
  );
}
