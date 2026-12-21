"use client";

import { useId, useRef } from "react";
import type { SourceType } from "@/lib/figure";
import { useDrawLine } from "@/lib/motion/hooks";
import { provenanceStyle } from "@/lib/provenance";

/** A thread: the one decorative element. A 1.5 px line with rounded ends that
 *  connects related things (meter → line → order → passport), styled by where its
 *  data comes from: solid for measured or billed, a dashed running stitch for
 *  AI-estimated, dotted for simulated.
 *
 *  It draws in from its start. DrawSVG works by rewriting stroke-dasharray, which
 *  would erase the stitch pattern, so the visible line keeps its pattern and a
 *  solid mask path over it is what draws. Decorative: hidden from screen readers. */
export function ThreadLine({ d, viewBox, provenance = "measured", draw = true, delay, onScroll, className, preserveAspectRatio = "none" }: {
  /** SVG path data, in viewBox units */
  d: string;
  /** "minX minY width height" */
  viewBox: string;
  provenance?: SourceType;
  /** animate drawing in (false: shown fully drawn) */
  draw?: boolean;
  delay?: number;
  onScroll?: boolean;
  className?: string;
  preserveAspectRatio?: string;
}) {
  const maskId = `thread-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const maskPath = useRef<SVGPathElement>(null);
  useDrawLine(maskPath, { delay, enabled: draw, onScroll });
  const style = provenanceStyle(provenance);
  const [x, y, w, h] = viewBox.split(/[\s,]+/).map(Number);
  // the mask brush is wider than the line at any scale; the mask region is the whole
  // viewBox (the default region is the path's bounding box, empty for a straight line)
  const brush = Math.max(w, h) / 30;
  return (
    <svg viewBox={viewBox} preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true" focusable="false">
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x={x - brush} y={y - brush} width={w + 2 * brush} height={h + 2 * brush}>
          <path ref={maskPath} d={d} fill="none" stroke="#fff" strokeWidth={brush} strokeLinecap="round" strokeLinejoin="round" />
        </mask>
      </defs>
      <path d={d} fill="none" stroke={style.stroke} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"
        strokeDasharray={style.dash ?? undefined} vectorEffect="non-scaling-stroke" mask={`url(#${maskId})`}
        data-provenance={provenance} />
    </svg>
  );
}
