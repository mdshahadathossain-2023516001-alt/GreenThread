"use client";

import { useRef } from "react";
import { SplitText, gsap, useGSAP } from "@/lib/motion/gsap";
import { DURATION, EASE, MOTION_QUERIES } from "@/lib/motion/tokens";

/** The hero headline, rising in line by line from behind a mask. Split by lines
 *  (built from whole words), never by character, so Bangla conjuncts stay intact;
 *  SplitText keeps the full sentence for screen readers (aria-label) and re-splits
 *  when fonts load or the width changes. A short fade under reduced motion. */
export function SplitHeadline({ text, className = "" }: { text: string; className?: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useGSAP(() => {
    const mm = gsap.matchMedia();
    mm.add(MOTION_QUERIES, (ctx) => {
      if (!ref.current) return;
      if (ctx.conditions?.reduce) {
        gsap.from(ref.current, { opacity: 0, duration: DURATION.reduced });
        return;
      }
      SplitText.create(ref.current, {
        type: "lines", mask: "lines", linesClass: "headline-line", autoSplit: true, aria: "auto",
        onSplit: (self) => gsap.from(self.lines, { yPercent: 160, opacity: 0, duration: DURATION.enter, ease: EASE.enter, stagger: 0.08 }),
      });
    });
  }, { scope: ref });
  return <h1 ref={ref} className={className}>{text}</h1>;
}
