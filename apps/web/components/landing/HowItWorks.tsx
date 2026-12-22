"use client";

import { useRef } from "react";
import { useRefreshAfterFonts } from "@/lib/motion/hooks";
import { gsap, useGSAP } from "@/lib/motion/gsap";
import { EASE } from "@/lib/motion/tokens";
import { ThreadDiagram, type DiagramLabels } from "./ThreadDiagram";

type Step = { key: string; title: string; body: string };

/** Monitor → Optimize → Trace → Report. From 768 px with motion allowed, the
 *  section pins and scrolling redraws the same thread diagram step by step: the
 *  meter's thread reaches the lines, flexible jobs slide out of the evening peak,
 *  the lines meet in the order, and the passport is signed. On phones and under
 *  reduced motion it is a plain list beside the finished drawing (no pinning).
 *  All four steps stay in the page for screen readers (faded with opacity only). */
export function HowItWorks({ ledger, title, steps, labels }: { ledger: string; title: string; steps: Step[]; labels: DiagramLabels }) {
  const root = useRef<HTMLElement>(null);
  const pin = useRef<HTMLDivElement>(null);
  useRefreshAfterFonts();
  useGSAP(() => {
    const mm = gsap.matchMedia();
    mm.add("(min-width: 768px) and (prefers-reduced-motion: no-preference)", () => {
      const items = gsap.utils.toArray<HTMLElement>(".how-step");
      const jobs = gsap.utils.toArray<SVGRectElement>(".gt-job");
      gsap.set(items.slice(1), { opacity: 0, y: 12 });
      gsap.set([".gt-in", ".gt-branch", ".gt-merge", ".gt-out", ".gt-seal-check"], { drawSVG: "0%" });
      gsap.set([".gt-node", ".gt-order", ".gt-tag", ".gt-seal"], { opacity: 0.15 });
      gsap.set(".gt-band-group", { opacity: 0.35 });
      jobs.forEach((j) => gsap.set(j, { x: Number(j.dataset.from) - Number(j.getAttribute("x")) }));
      const swap = (from: number, to: number) => (tl: gsap.core.Timeline) =>
        tl.to(items[from], { opacity: 0, y: -12, duration: 0.3 }).to(items[to], { opacity: 1, y: 0, duration: 0.3 }, "<");
      const tl = gsap.timeline({
        defaults: { ease: "none" },
        scrollTrigger: { trigger: pin.current, pin: true, start: "top top", end: "+=300%", scrub: 0.6 },
      });
      // 1 Monitor: energy leaves the meter and reaches the lines
      tl.to(".gt-in", { drawSVG: "100%", duration: 0.3 })
        .to(".gt-branch", { drawSVG: "100%", duration: 0.5 })
        .to(".gt-node", { opacity: 1, duration: 0.4 }, "<");
      // 2 Optimize: flexible jobs move out of the 17:00-23:00 peak
      swap(0, 1)(tl);
      tl.to(".gt-band-group", { opacity: 1, duration: 0.3 }, "<").to(jobs, { x: 0, duration: 0.8, ease: EASE.enter });
      // 3 Trace: each line's share meets in the order
      swap(1, 2)(tl);
      tl.to(".gt-merge", { drawSVG: "100%", duration: 0.5 }).to(".gt-order", { opacity: 1, duration: 0.3 }).to(".gt-out", { drawSVG: "100%", duration: 0.3 });
      // 4 Report: the passport is signed
      swap(2, 3)(tl);
      tl.to(".gt-tag", { opacity: 1, duration: 0.4 }).to(".gt-seal", { opacity: 1, duration: 0.3 }).to(".gt-seal-check", { drawSVG: "100%", duration: 0.3 })
        .to({}, { duration: 0.4 });
    });
  }, { scope: root });

  return (
    <section ref={root} aria-labelledby="how-title" className="bg-cotton">
      <div ref={pin} className="mx-auto max-w-6xl px-4 py-16 sm:px-6 md:flex md:min-h-dvh md:items-center md:py-0">
        <div className="grid w-full gap-10 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:items-center">
          <div>
            <p className="ledger text-ink-500">{ledger}</p>
            <h2 id="how-title" className="mt-2 font-display text-h1 font-medium text-brand-900">{title}</h2>
            <ol className="mt-8 space-y-6 md:grid md:space-y-0">
              {steps.map((s, i) => (
                <li key={s.key} className="how-step md:col-start-1 md:row-start-1">
                  <p className="font-ledger text-xs text-brand-700">{String(i + 1).padStart(2, "0")} / {String(steps.length).padStart(2, "0")}</p>
                  <h3 className="mt-1 text-h3 font-semibold text-ink-900">{s.title}</h3>
                  <p className="mt-2 max-w-md text-ink-700">{s.body}</p>
                </li>
              ))}
            </ol>
          </div>
          <ThreadDiagram labels={labels} tone="cotton" className="h-auto w-full" />
        </div>
      </div>
    </section>
  );
}
