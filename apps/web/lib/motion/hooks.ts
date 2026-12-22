"use client";

// The motion layer's hooks. Each runs inside useGSAP, so every tween and
// ScrollTrigger it creates is reverted when the component unmounts or the route
// changes (and under React 19 StrictMode's double mount). gsap.matchMedia picks
// full motion or, with prefers-reduced-motion, a short fade instead of movement.
// Only transform, opacity and SVG stroke properties are animated: no layout shift.
import { useCallback, useEffect, useRef, type DependencyList, type RefObject } from "react";
import { Flip, ScrollTrigger, gsap, useGSAP } from "./gsap";
import { DURATION, EASE, MOTION_QUERIES, SETTLE_Y, staggerFor } from "./tokens";

export type MotionMode = "full" | "reduce";
type Scope = RefObject<Element | null>;

/** Run `build` once per dependency change with the viewer's motion mode, inside a
 *  GSAP context scoped to `scope` (selectors resolve inside it; all is reverted on unmount). */
export function useMotion(scope: Scope, build: (mode: MotionMode) => void, deps: DependencyList = []) {
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOTION_QUERIES, (ctx) => {
        build(ctx.conditions?.reduce ? "reduce" : "full");
      });
    },
    { scope, dependencies: [...deps], revertOnUpdate: true },
  );
}

/** Content settles in: up from SETTLE_Y px and fades in (fade only under reduced motion).
 *  `onScroll`: wait until the element scrolls into view. */
export function useReveal(ref: Scope, opts: { delay?: number; onScroll?: boolean } = {}) {
  const { delay = 0, onScroll = false } = opts;
  useMotion(ref, (mode) => {
    const el = ref.current;
    if (!el) return;
    const scrollTrigger = onScroll ? { trigger: el, start: "top 90%", once: true } : undefined;
    if (mode === "reduce") {
      // no choreography under reduced motion: a short fade, straight away
      gsap.from(el, { autoAlpha: 0, duration: DURATION.reduced, scrollTrigger });
      return;
    }
    gsap.from(el, { autoAlpha: 0, y: SETTLE_Y, duration: DURATION.enter, ease: EASE.enter, delay, scrollTrigger });
  }, [delay, onScroll]);
}

/** New items of a list fade in with a short stagger (items already shown stay put).
 *  `selector` is resolved inside `ref`; pass the row keys as `deps`. */
export function useStaggerList(ref: Scope, selector = ":scope > *", deps: DependencyList = []) {
  const seen = useRef(new WeakSet<Element>());
  useMotion(ref, (mode) => {
    if (!ref.current) return;
    const fresh = gsap.utils.toArray<Element>(selector, ref.current).filter((el) => !seen.current.has(el));
    fresh.forEach((el) => seen.current.add(el));
    if (!fresh.length) return;
    if (mode === "reduce") {
      gsap.from(fresh, { autoAlpha: 0, duration: DURATION.reduced });
      return;
    }
    gsap.from(fresh, { autoAlpha: 0, y: SETTLE_Y / 2, duration: DURATION.enter, ease: EASE.enter, stagger: staggerFor(fresh.length) });
  }, deps);
}

/** Filtering and sorting move items smoothly (GSAP Flip). Call `capture()` right
 *  before the state change that reorders the list; pass that state as `deps`. */
export function useFlipList(ref: Scope, selector = ":scope > *", deps: DependencyList = []) {
  const state = useRef<Flip.FlipState | null>(null);
  const capture = useCallback(() => {
    if (ref.current) state.current = Flip.getState(gsap.utils.toArray<Element>(selector, ref.current));
  }, [ref, selector]);
  useMotion(ref, (mode) => {
    const before = state.current;
    state.current = null;
    if (!before || !ref.current) return;
    const appear = (els: Element[]) => gsap.fromTo(els, { autoAlpha: 0 }, { autoAlpha: 1, duration: DURATION.reduced });
    if (mode === "reduce") {
      // no movement: only items that arrive fade in
      appear(gsap.utils.toArray<Element>(selector, ref.current).filter((el) => !before.targets.includes(el)));
      return;
    }
    Flip.from(before, {
      targets: gsap.utils.toArray<Element>(selector, ref.current),
      duration: DURATION.enter,
      ease: EASE.enter,
      onEnter: appear,
      onLeave: (els) => gsap.to(els, { autoAlpha: 0, duration: DURATION.reduced }),
    });
  }, deps);
  return capture;
}

/** An SVG path draws in from its start (DrawSVG); under reduced motion it fades in.
 *  `enabled: false` shows it fully drawn at once. */
export function useDrawLine(ref: RefObject<SVGGeometryElement | null>, opts: { delay?: number; enabled?: boolean; onScroll?: boolean } = {}) {
  const { delay = 0, enabled = true, onScroll = false } = opts;
  useMotion(ref, (mode) => {
    const el = ref.current;
    if (!el || !enabled) return;
    const scrollTrigger = onScroll ? { trigger: el, start: "top 90%", once: true } : undefined;
    if (mode === "reduce") {
      gsap.from(el, { autoAlpha: 0, duration: DURATION.reduced, scrollTrigger });
      return;
    }
    gsap.fromTo(el, { drawSVG: "0%" }, { drawSVG: "100%", duration: DURATION.draw, ease: EASE.enter, delay, scrollTrigger });
  }, [delay, enabled, onScroll]);
}

/** ScrollTrigger positions depend on layout: measure again once web fonts have loaded. */
export function useRefreshAfterFonts() {
  useEffect(() => {
    let live = true;
    document.fonts?.ready.then(() => live && ScrollTrigger.refresh());
    return () => {
      live = false;
    };
  }, []);
}
