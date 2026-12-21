"use client";

// Recharts animation on the design's motion tokens: lines draw left to right and
// bars grow once, 0.8 s ease-out; nothing moves under prefers-reduced-motion.
import { useSyncExternalStore } from "react";
import { DURATION } from "./tokens";

const QUERY = "(prefers-reduced-motion: reduce)";
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(QUERY);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

/** Whether a media query matches (false on the server). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(query); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => window.matchMedia(query).matches, () => false);
}

/** true when the viewer asked for reduced motion (and on the server). */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => true);
}

/** Spread onto a Recharts <Line>, <Bar> or <Area>. */
export function useChartMotion() {
  const reduced = useReducedMotion();
  return { isAnimationActive: !reduced, animationDuration: DURATION.draw * 1000, animationEasing: "ease-out" as const };
}
