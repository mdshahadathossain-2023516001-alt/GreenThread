"use client";

import { useRef } from "react";
import { gsap } from "@/lib/motion/gsap";
import { useMotion } from "@/lib/motion/hooks";
import { DURATION, EASE } from "@/lib/motion/tokens";

type Format = (v: number | null | undefined) => string;

/** A figure that counts up to its value once, the first time it is seen.
 *
 *  - `format` does the formatting (pass useFormat().num or a wrapper), so Bangla
 *    digits, decimals and the "–" for a missing value work as everywhere else.
 *  - The final value is always in the DOM and is what screen readers read and what
 *    shows without JavaScript; while counting it is only made transparent, and it
 *    keeps reserving its width, so nothing around it moves.
 *  - Under reduced motion the value fades in instead of counting.
 *  - Later changes of `value` show the new value at once (no recount). */
export function AnimatedNumber({ value, format, from = 0, align = "start", className = "" }: {
  value: number | null | undefined; format: Format; from?: number; align?: "start" | "end"; className?: string;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const shown = useRef<HTMLSpanElement>(null);
  const counter = useRef<HTMLSpanElement>(null);
  const counted = useRef(false);
  const final = format(value);

  useMotion(root, (mode) => {
    if (counted.current || value == null || !Number.isFinite(value) || !shown.current || !counter.current) return;
    counted.current = true;
    const trigger = { trigger: root.current, start: "top 95%", once: true };
    if (mode === "reduce") {
      gsap.from(shown.current, { autoAlpha: 0, duration: DURATION.reduced, scrollTrigger: trigger });
      return;
    }
    const n = { v: from };
    const swap = (counting: boolean) => {
      gsap.set(shown.current, { opacity: counting ? 0 : 1 });
      gsap.set(counter.current, { opacity: counting ? 1 : 0 });
    };
    gsap.to(n, {
      v: value, duration: DURATION.draw, ease: EASE.enter, scrollTrigger: trigger,
      onStart: () => swap(true),
      onUpdate: () => { if (counter.current) counter.current.textContent = format(n.v); },
      onComplete: () => swap(false),
    });
  }, [value]);

  return (
    <span ref={root} className={`relative inline-block tabular-nums ${className}`}>
      <span ref={shown}>{final}</span>
      <span ref={counter} aria-hidden="true"
        className={`pointer-events-none absolute inset-y-0 opacity-0 ${align === "end" ? "right-0" : "left-0"} whitespace-nowrap`} />
    </span>
  );
}
