"use client";

// The one place that imports GSAP. Client components get gsap, its plugins and
// the useGSAP hook from here, so plugins are registered exactly once and GSAP
// never reaches server code (test/motion.test.ts checks this).
// All GSAP plugins are free since 2025 and ship in the public "gsap" package.
import { useGSAP } from "@gsap/react";
import { gsap } from "gsap";
import { DrawSVGPlugin } from "gsap/DrawSVGPlugin";
import { Flip } from "gsap/Flip";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";

if (typeof window !== "undefined") {
  gsap.registerPlugin(useGSAP, DrawSVGPlugin, Flip, ScrollTrigger, SplitText);
}

export { DrawSVGPlugin, Flip, ScrollTrigger, SplitText, gsap, useGSAP };
