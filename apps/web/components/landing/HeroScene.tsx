"use client";

import { useRef } from "react";
import { gsap, useGSAP } from "@/lib/motion/gsap";
import { DURATION, EASE, MOTION_QUERIES } from "@/lib/motion/tokens";
import { ThreadDiagram, type DiagramLabels } from "./ThreadDiagram";

/** The hero's one moment, "from meter to garment": the thread draws from the meter
 *  through the three lines into the order, the passport tag settles, its QR code
 *  fills in and the verified seal stamps on. At most 1.4 s; the static drawing is
 *  server-rendered, so the page is complete before (or without) the animation. */
export default function HeroScene({ labels }: { labels: DiagramLabels }) {
  const root = useRef<HTMLDivElement>(null);
  useGSAP(() => {
    const mm = gsap.matchMedia();
    mm.add(MOTION_QUERIES, (ctx) => {
      if (ctx.conditions?.reduce) {
        gsap.from("svg", { opacity: 0, duration: DURATION.reduced });
        return;
      }
      const draw = (sel: string, d: number, extra: gsap.TweenVars = {}) => [sel, { drawSVG: "0%" }, { drawSVG: "100%", duration: d, ...extra }] as const;
      const tl = gsap.timeline({ defaults: { ease: EASE.enter }, delay: 0.2 })
        .from(".gt-meter", { opacity: 0, scale: 0.8, transformOrigin: "50% 50%", duration: 0.25 })
        .fromTo(...draw(".gt-in", 0.15))
        .fromTo(...draw(".gt-branch", 0.3, { stagger: 0.05 }))
        .from(".gt-node", { opacity: 0, y: 6, duration: 0.2, stagger: 0.05 }, "-=0.2")
        .fromTo(...draw(".gt-merge", 0.3, { stagger: 0.05 }), "-=0.05")
        .from(".gt-order", { opacity: 0, scale: 0.6, transformOrigin: "50% 50%", duration: 0.15 })
        .fromTo(...draw(".gt-out", 0.12))
        .from(".gt-tag", { opacity: 0, y: 8, duration: 0.2 })
        .from(".gt-qr rect", { opacity: 0, duration: 0.08, stagger: { each: 0.004, from: "random" } }, "-=0.05")
        .from(".gt-seal", { scale: 0, transformOrigin: "50% 50%", duration: 0.3, ease: EASE.seal })
        .fromTo(...draw(".gt-seal-check", 0.15), "-=0.1")
        .from(".gt-band-group", { opacity: 0, duration: 0.25 }, "<");
      // the whole sequence never runs longer than a hero moment may
      if (tl.duration() > DURATION.hero) tl.timeScale(tl.duration() / DURATION.hero);
    });
  }, { scope: root });
  return (
    <div ref={root} className="w-full">
      <ThreadDiagram labels={labels} tone="ink" className="h-auto w-full" />
    </div>
  );
}
