"use client";

import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Stepper, type Step } from "@/components/ui/Stepper";
import { gsap, useGSAP } from "@/lib/motion/gsap";
import { DURATION, EASE, MOTION_QUERIES } from "@/lib/motion/tokens";

export type PassportStatus = "draft" | "in_review" | "approved" | "rejected" | "published" | "superseded";
const ORDER = ["draft", "in_review", "approved", "published"] as const;

/** Where a passport stands: draft → in review → approved → published, joined by a
 *  thread that is a dashed stitch until a step is done and solid after.
 *
 *  The order detail's hero moment: when the passport is published in this session
 *  (`justPublished`), the dashed joins turn solid one after another, then the
 *  saffron seal stamps on with the hash. At rest it simply shows the state; under
 *  reduced motion the change fades in. */
export function PassportProgress({ status, justPublished, publicSlug }: {
  status: PassportStatus; justPublished?: { sha256: string } | null; publicSlug?: string | null;
}) {
  const { t } = useTranslation("orders");
  const root = useRef<HTMLDivElement>(null);
  const reached = status === "superseded" ? 3 : status === "rejected" ? 1 : ORDER.indexOf(status as (typeof ORDER)[number]);
  const steps: Step[] = ORDER.map((k, i) => ({
    key: k,
    label: t(`status.${k}`),
    state: status === "rejected" && i === 1 ? "error"
      : i < reached || (i === reached && (k === "published")) ? "done"
      : i === reached ? "current" : "upcoming",
    verified: k === "published",
  }));
  const published = status === "published" || status === "superseded";

  useGSAP(() => {
    if (!justPublished) return;
    const mm = gsap.matchMedia();
    mm.add({ ...MOTION_QUERIES, wide: "(min-width: 640px)" }, (ctx) => {
      if (ctx.conditions?.reduce) {
        gsap.from(".progress-seal", { opacity: 0, duration: DURATION.reduced });
        return;
      }
      const axis = ctx.conditions?.wide ? "scaleX" : "scaleY";
      // publishing always follows "approved": the joins up to it were solid already,
      // so only the thread into "published" (and that step's mark) is drawn now
      const newJoins = gsap.utils.toArray<HTMLElement>(".stepper-fill").slice(ORDER.indexOf("approved"));
      const newMarks = gsap.utils.toArray<HTMLElement>("[data-step-mark]").slice(ORDER.indexOf("published"));
      gsap.timeline({ defaults: { ease: EASE.enter } })
        .fromTo(newJoins, { [axis]: 0 }, { [axis]: 1, duration: DURATION.enter })
        .from(newMarks, { scale: 0.6, duration: DURATION.hover })
        .from(".progress-seal", { opacity: 0, y: 6, duration: DURATION.hover })
        .from(".progress-seal-mark", { scale: 0, rotate: -12, opacity: 0, transformOrigin: "50% 50%", duration: DURATION.enter, ease: EASE.seal }, "<")
        .fromTo(".progress-seal-check", { drawSVG: "0%" }, { drawSVG: "100%", duration: DURATION.hover }, "-=0.2")
        .from(".progress-seal-text", { opacity: 0, x: -6, duration: DURATION.hover }, "<");
    });
  }, { scope: root, dependencies: [justPublished], revertOnUpdate: true });

  return (
    <div ref={root} className="space-y-4">
      <Stepper steps={steps} label={t("progress.label")} />
      {published && (
        <div className="progress-seal flex items-center gap-3 rounded-card border border-accent-100 bg-accent-50 p-3">
          <svg aria-hidden="true" viewBox="0 0 40 40" className="progress-seal-mark size-10 shrink-0">
            <circle cx="20" cy="20" r="19" fill="var(--gt-seal)" />
            <path className="progress-seal-check" d="M12.5 20.5 l5 5 l10 -11" fill="none" stroke="var(--gt-ink-surface)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div className="progress-seal-text min-w-0">
            <p className="text-sm font-semibold text-ink-900">{t("progress.sealed")}</p>
            {justPublished?.sha256 ? (
              <p className="break-all font-ledger text-xs text-ink-600">{t("progress.hash")} {justPublished.sha256}</p>
            ) : publicSlug ? (
              <a href={`/p/${publicSlug}`} className="text-sm text-brand-700 underline underline-offset-4 hover:text-brand-800">{t("progress.open_public")}</a>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
