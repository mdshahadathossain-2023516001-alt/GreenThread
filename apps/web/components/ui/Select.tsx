"use client";

import { Field } from "./Field";
import { FIELD, FIELD_BORDER } from "./styles";

type Props = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "id"> & {
  label: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; loading?: boolean; ref?: React.Ref<HTMLSelectElement>;
};

/** A labelled native select (keyboard and screen readers work as everywhere else),
 *  drawn to match the inputs. */
export function Select({ label, hint, error, loading = false, className = "", children, ...props }: Props) {
  return (
    <Field label={label} hint={hint} error={error} loading={loading} className={className}>
      {({ id, describedBy, invalid }) => (
        <>
          <select {...props} id={id} aria-describedby={describedBy} aria-invalid={invalid || undefined} aria-busy={loading || undefined}
            className={`${FIELD} appearance-none pr-9 ${invalid ? FIELD_BORDER.invalid : FIELD_BORDER.normal}`}>
            {children}
          </select>
          {!loading && (
            <svg aria-hidden="true" viewBox="0 0 12 12" className="pointer-events-none absolute right-3 top-1/2 size-3 -translate-y-1/2 text-ink-500">
              <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </>
      )}
    </Field>
  );
}
