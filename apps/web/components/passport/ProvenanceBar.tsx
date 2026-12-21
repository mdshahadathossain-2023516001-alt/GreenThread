"use client";

import { useRef } from "react";
import type { SourceType } from "@/lib/figure";
import { gsap, useGSAP } from "@/lib/motion/gsap-lite";
import { DURATION, EASE, MOTION_QUERIES } from "@/lib/motion/tokens";

/** One bar split by where the footprint's data comes from, plus a legend with each
 *  share in words and figures. Every source type has its own fill pattern (solid,
 *  solid grey, stitch stripes, dots) as well as a label, so colour is never the only
 *  cue. The bar is decorative (the legend carries the data). It fills segment by
 *  segment once; the server HTML already has the final widths. */
export function ProvenanceBar({ shares, labels, values, caption }: {
  shares: Record<SourceType, number>; labels: Record<SourceType, string>; values: Record<SourceType, string>; caption: string;
}) {
  const root = useRef<HTMLElement>(null);
  const order: SourceType[] = ["measured", "bill", "estimated", "simulated"];
  const total = order.reduce((s, k) => s + Math.max(0, shares[k] ?? 0), 0) || 1;
  useGSAP(() => {
    const mm = gsap.matchMedia();
    mm.add(MOTION_QUERIES, (ctx) => {
      const segs = gsap.utils.toArray<HTMLElement>(".seg");
      if (ctx.conditions?.reduce) {
        gsap.from(segs, { opacity: 0, duration: DURATION.reduced });
        return;
      }
      gsap.from(segs, { scaleX: 0, transformOrigin: "left center", duration: DURATION.enter, ease: EASE.enter, stagger: DURATION.press, delay: 0.3 });
    });
  }, { scope: root });

  return (
    <figure ref={root} className="m-0">
      <figcaption className="sr-only">{caption}</figcaption>
      <div aria-hidden="true" className="flex h-4 w-full gap-0.5 overflow-hidden rounded-full bg-ink-100">
        {order.filter((k) => (shares[k] ?? 0) > 0).map((k) => (
          <span key={k} className={`seg fill-${k} block h-full`} style={{ width: `${((shares[k] ?? 0) / total) * 100}%` }} />
        ))}
      </div>
      <ul className="mt-3 grid grid-cols-1 gap-2 text-sm min-[420px]:grid-cols-2 sm:grid-cols-4">
        {order.map((k) => (
          <li key={k} className={`flex items-center gap-2 ${(shares[k] ?? 0) > 0 ? "text-ink-900" : "text-ink-500"}`}>
            <span aria-hidden="true" className={`fill-${k} block size-3.5 shrink-0 rounded-sm border border-ink-200`} />
            <span className="min-w-0 flex-1">{labels[k]}</span>
            <span className="font-ledger tabular-nums">{values[k]}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
