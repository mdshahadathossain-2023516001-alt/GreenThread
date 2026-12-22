"use client";

import { useRef } from "react";
import { useReveal } from "@/lib/motion/hooks";

/** Its children settle in (up 12 px and fade in); a short fade under reduced motion.
 *  The server-rendered HTML is fully visible, so the page works before any script runs. */
export function Reveal({ children, delay, onScroll, className }: {
  children: React.ReactNode; delay?: number; onScroll?: boolean; className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref, { delay, onScroll });
  return <div ref={ref} className={className}>{children}</div>;
}
