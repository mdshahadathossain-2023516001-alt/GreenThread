"use client";

import { useRef } from "react";
import { gsap, useGSAP } from "@/lib/motion/gsap-lite";
import { DURATION, EASE, MOTION_QUERIES } from "@/lib/motion/tokens";

/** The passport's verified state, and its one hero moment: the saffron seal stamps
 *  on, then its check mark draws in. The server HTML already shows the final seal,
 *  so the page reads the same with no script; under reduced motion it only fades.
 *  Not verified: a plain red mark and words, never animated. The labels come
 *  translated from the server page (it follows ?lang, not the app cookie). */
export function VerifiedSeal({ verified, title, detail }: { verified: boolean; title: string; detail?: string }) {
  const root = useRef<HTMLDivElement>(null);
  useGSAP(() => {
    if (!verified) return;
    const mm = gsap.matchMedia();
    mm.add(MOTION_QUERIES, (ctx) => {
      if (ctx.conditions?.reduce) {
        gsap.from(".seal", { opacity: 0, duration: DURATION.reduced });
        return;
      }
      gsap.timeline({ delay: 0.15 })
        .from(".seal", { scale: 0.6, rotate: -12, opacity: 0, duration: DURATION.enter, ease: EASE.seal })
        .fromTo(".seal-check", { drawSVG: "0%" }, { drawSVG: "100%", duration: DURATION.hover * 1.6, ease: EASE.enter }, "-=0.15")
        .from(".seal-text", { opacity: 0, x: -6, duration: DURATION.hover, ease: EASE.enter }, "<");
    });
  }, { scope: root });

  return (
    <div ref={root} className="flex items-center gap-3" aria-live="polite">
      {verified ? (
        <svg aria-hidden="true" viewBox="0 0 56 56" className="seal size-14 shrink-0">
          <circle cx="28" cy="28" r="26" fill="var(--gt-seal)" />
          <circle cx="28" cy="28" r="21.5" fill="none" stroke="var(--gt-ink-surface)" strokeWidth="1.5" strokeDasharray="2 3" strokeLinecap="round" opacity="0.55" />
          <path className="seal-check" d="M18 29 l7 7 l13 -15" fill="none" stroke="var(--gt-ink-surface)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <svg aria-hidden="true" viewBox="0 0 56 56" className="size-14 shrink-0">
          <circle cx="28" cy="28" r="26" fill="#fff" />
          <path d="M20 20 l16 16 M36 20 l-16 16" stroke="var(--gt-alert)" strokeWidth="4" strokeLinecap="round" />
        </svg>
      )}
      <div className="seal-text min-w-0">
        <p className={`text-lg font-semibold leading-tight ${verified ? "text-white" : "text-alert-100"}`}>{title}</p>
        {detail && <p className="font-ledger text-xs text-brand-100">{detail}</p>}
      </div>
    </div>
  );
}
