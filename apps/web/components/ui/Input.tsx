"use client";

import { Field } from "./Field";
import { FIELD, FIELD_BORDER } from "./styles";

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, "id"> & {
  label: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; loading?: boolean; ref?: React.Ref<HTMLInputElement>;
};

/** A labelled text, number, date or file input. `loading` marks it busy with a
 *  spinner (e.g. while a value is being checked); `error` marks it invalid. */
export function Input({ label, hint, error, loading = false, className = "", ...props }: Props) {
  return (
    <Field label={label} hint={hint} error={error} loading={loading} className={className}>
      {({ id, describedBy, invalid }) => (
        <input {...props} id={id} aria-describedby={describedBy} aria-invalid={invalid || undefined} aria-busy={loading || undefined}
          className={`${FIELD} ${invalid ? FIELD_BORDER.invalid : FIELD_BORDER.normal} ${loading ? "pr-9" : ""}`} />
      )}
    </Field>
  );
}
