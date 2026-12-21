"use client";

import { useTranslation } from "react-i18next";
import { FOCUS } from "./styles";

export type StepState = "done" | "current" | "upcoming" | "error";
export type Step = { key: string; label: React.ReactNode; state: StepState; verified?: boolean; hint?: React.ReactNode };

const MARK: Record<StepState, string> = {
  done: "border-brand-600 bg-brand-600 text-white",
  current: "border-brand-600 bg-white text-brand-700",
  upcoming: "border-dashed border-ink-400 bg-white text-ink-500",
  error: "border-alert-600 bg-alert-50 text-alert-700",
};

/** Progress through fixed steps, e.g. a passport: draft → in review → approved →
 *  published. Joined by a thread: solid where a step is done, a dashed running
 *  stitch where it is not yet. A `verified` done step gets the saffron mark.
 *  Each step's state is also spelled out for screen readers. Vertical on phones,
 *  across the card from `sm` up; no fixed widths, so Bangla labels wrap. */
export function Stepper({ steps, label, onSelect }: { steps: Step[]; label?: string; onSelect?: (key: string) => void }) {
  const { t } = useTranslation("common");
  return (
    <ol aria-label={label ?? t("stepper.label")} className="flex flex-col gap-0 sm:flex-row sm:gap-2">
      {steps.map((s, i) => {
        const last = i === steps.length - 1;
        const joinDone = s.state === "done" && steps[i + 1] && steps[i + 1].state !== "upcoming";
        const mark = s.verified && s.state === "done" ? "border-accent-500 bg-accent-500 text-ink-900" : MARK[s.state];
        const body = (
          <>
            <span aria-hidden="true" data-step-mark className={`flex size-7 shrink-0 items-center justify-center rounded-full border-2 font-ledger text-xs font-semibold ${mark}`}>
              {s.state === "done" ? "✓" : s.state === "error" ? "!" : i + 1}
            </span>
            <span className="min-w-0 pt-0.5 sm:pt-0">
              <span className={`block text-sm font-medium ${s.state === "upcoming" ? "text-ink-600" : "text-ink-900"}`}>{s.label}</span>
              <span className="sr-only">{t(`stepper.${s.state}`)}</span>
              {s.hint && <span className="block text-xs text-ink-500">{s.hint}</span>}
            </span>
          </>
        );
        return (
          <li key={s.key} aria-current={s.state === "current" ? "step" : undefined} className="relative flex min-w-0 flex-1 gap-3 pb-5 sm:flex-col sm:gap-2 sm:pb-0">
            {!last && (
              <>
                {/* the running stitch, and the solid thread laid over it once the step is done
                    (PassportProgress animates .stepper-fill when a passport is published) */}
                <span aria-hidden="true" className="absolute left-[13px] top-8 bottom-1 border-l-2 border-dashed border-ink-300 sm:left-9 sm:right-1 sm:top-[13px] sm:bottom-auto sm:border-l-0 sm:border-t-2" />
                <span aria-hidden="true" className={`stepper-fill absolute left-[13px] top-8 bottom-1 origin-top border-l-2 border-solid border-brand-500 sm:left-9 sm:right-1 sm:top-[13px] sm:bottom-auto sm:origin-left sm:border-l-0 sm:border-t-2 ${joinDone ? "" : "invisible"}`} />
              </>
            )}
            {onSelect ? (
              <button type="button" onClick={() => onSelect(s.key)} className={`flex gap-3 text-left sm:flex-col sm:gap-2 rounded-card ${FOCUS}`}>{body}</button>
            ) : body}
          </li>
        );
      })}
    </ol>
  );
}
