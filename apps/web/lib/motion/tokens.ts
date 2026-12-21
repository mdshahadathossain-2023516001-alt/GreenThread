// Motion tokens (docs/greenthread-frontend-plan.md, "Motion with GSAP").
// Every animation traces a thread: energy flowing to where it is counted, or a
// record settling into a verified state. Nothing moves only to decorate.
// Plain values with no imports, so tests and server code can read them.

/** Seconds. Hover and press 0.15-0.3, entrances 0.5-0.8, a hero sequence at most 1.4. */
export const DURATION = {
  press: 0.15,
  hover: 0.25,
  enter: 0.6,
  draw: 0.8,         // a thread line drawing in
  section: 0.8,      // section and page changes
  hero: 1.4,         // the longest whole sequence on a page
  reduced: 0.2,      // the fade that replaces every movement under prefers-reduced-motion
} as const;

/** Weighted easing; never linear or bouncy defaults. */
export const EASE = {
  enter: "power3.out",
  section: "expo.inOut",
  seal: "back.out(1.4)",   // only the passport "verified" seal
} as const;

/** Seconds between list items, and the cap on a whole stagger. */
export const STAGGER = {
  list: 0.04,
  maxTotal: 0.4,
} as const;

/** Distance in px that content settles from as it arrives. */
export const SETTLE_Y = 12;

/** gsap.matchMedia conditions: full motion, or fades only. */
export const MOTION_QUERIES = {
  full: "(prefers-reduced-motion: no-preference)",
  reduce: "(prefers-reduced-motion: reduce)",
} as const;

/** Stagger per item for `count` items, so a long list never takes longer than STAGGER.maxTotal. */
export function staggerFor(count: number): number {
  if (count <= 1) return 0;
  return Math.min(STAGGER.list, STAGGER.maxTotal / (count - 1));
}
