"use client";

import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { Field } from "@/components/ui/Field";
import { FIELD, FIELD_BORDER, FOCUS } from "@/components/ui/styles";
import { useFormat } from "@/lib/format";
import { PASSWORD_RULES, RULE_NAMES, passwordProblems } from "@/lib/validation/password";

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, "id" | "type"> & {
  label: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; ref?: React.Ref<HTMLInputElement>;
};

/** A password box with a show/hide button. */
export function PasswordField({ label, hint, error, className = "", ...props }: Props) {
  const { t } = useTranslation("auth");
  const [shown, setShown] = useState(false);
  return (
    <Field label={label} hint={error ? undefined : hint} error={error} className={className}>
      {({ id, describedBy, invalid }) => (
        <>
          <input {...props} id={id} type={shown ? "text" : "password"} autoCapitalize="none" autoCorrect="off" spellCheck={false} required
            aria-describedby={describedBy} aria-invalid={invalid || undefined}
            className={`${FIELD} pr-20 ${invalid ? FIELD_BORDER.invalid : FIELD_BORDER.normal}`} />
          <button type="button" aria-pressed={shown} aria-label={t(shown ? "hide_password" : "show_password")} onClick={() => setShown(!shown)}
            className={`absolute inset-y-0 right-0 min-w-14 rounded-card px-3 text-sm font-medium text-link hover:underline ${FOCUS}`}>
            {t(shown ? "hide" : "show")}
          </button>
        </>
      )}
    </Field>
  );
}

/** Several messages for one field, one to a line. */
export function Messages({ list }: { list: string[] }) {
  return <>{list.map((m, i) => <Fragment key={m}>{i > 0 && <br />}{m}</Fragment>)}</>;
}

/** The two boxes for a new password and the checklist that ticks each rule as it is met.
 *  `tried`: the form was sent, so every mistake shows; before that a box shows its mistakes
 *  once the person has left it. `error`: a refusal from the server. */
export function NewPasswordFields({ label, again, value, onChange, tried, error, passwordRef, againRef }: {
  label: string; again: string; value: { password: string; again: string }; onChange: (v: { password: string; again: string }) => void;
  tried: boolean; error?: string; passwordRef?: React.Ref<HTMLInputElement>; againRef?: React.Ref<HTMLInputElement>;
}) {
  const { t } = useTranslation("auth");
  const f = useFormat();
  const [left, setLeft] = useState({ password: false, again: false });
  const missing = passwordProblems(value.password);
  const met = RULE_NAMES.filter((k) => PASSWORD_RULES[k](value.password));
  const shown = missing.filter((k) => k === "long" || tried || (left.password && value.password));
  const messages = shown.length ? shown.map((k) => t(`password_error.${k}`)) : error ? [error] : [];
  return (
    <>
      <div className="min-w-0">
        <PasswordField label={label} autoComplete="new-password" value={value.password} ref={passwordRef}
          onChange={(e) => onChange({ ...value, password: e.target.value })} onBlur={() => setLeft((x) => ({ ...x, password: true }))}
          error={messages.length ? <Messages list={messages} /> : undefined} />
        <ul className="mt-2 space-y-1 text-xs" aria-label={t("password_rules_title")}>
          {RULE_NAMES.map((k) => {
            const ok = met.includes(k);
            return (
              <li key={k} data-met={ok} className={`flex items-start gap-2 ${ok ? "font-medium text-heading-2" : "text-muted"}`}>
                <span aria-hidden="true" className={`mt-px inline-flex size-4 shrink-0 items-center justify-center rounded-full border text-[10px] leading-none ${ok ? "border-brand-700 bg-brand-700 text-white" : "border-line-strong"}`}>{ok && "✓"}</span>
                <span>{t(`password_rule.${k}`)}<span className="sr-only"> ({t(ok ? "rule_met" : "rule_missing")})</span></span>
              </li>
            );
          })}
        </ul>
        <p className="sr-only" aria-live="polite">{value.password && t("rules_met", { met: f.num(met.length, 0), all: f.num(RULE_NAMES.length, 0) })}</p>
      </div>
      <PasswordField label={again} autoComplete="new-password" value={value.again} ref={againRef}
        onChange={(e) => onChange({ ...value, again: e.target.value })} onBlur={() => setLeft((x) => ({ ...x, again: true }))}
        error={value.password !== value.again && (tried || (left.again && value.again)) ? t("password_error.mismatch") : undefined} />
    </>
  );
}
