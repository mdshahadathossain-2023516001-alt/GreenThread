"use client";

// A light GSAP entry for public pages with a strict script budget (the public
// passport: under 200 KB of JavaScript). Core and DrawSVG only; app screens use
// lib/motion/gsap.ts, which also registers ScrollTrigger, Flip and SplitText.
import { useGSAP } from "@gsap/react";
import { gsap } from "gsap";
import { DrawSVGPlugin } from "gsap/DrawSVGPlugin";

if (typeof window !== "undefined") {
  gsap.registerPlugin(useGSAP, DrawSVGPlugin);
}

export { DrawSVGPlugin, gsap, useGSAP };
