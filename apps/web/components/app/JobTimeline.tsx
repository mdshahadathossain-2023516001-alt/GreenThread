"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { gsap, useGSAP } from "@/lib/motion/gsap";
import { useFlipList } from "@/lib/motion/hooks";
import { DURATION, EASE, MOTION_QUERIES } from "@/lib/motion/tokens";
import { useFormat } from "@/lib/format";

export type TimelineJob = { id: string; name: string; start_at: string; end_at: string; usual_start_at: string | null; moved: boolean };

/** Each flexible job on a 24-hour line with the tariff peak shaded. Before a plan
 *  is accepted the jobs sit at their usual times, with a dashed outline where the
 *  plan puts them; when it is accepted (`status` turns "accepted" in this session)
 *  the blocks slide to their planned times, out of the peak (GSAP Flip), and the
 *  peak figure counts down from before to after. Under reduced motion they just move. */
export function JobTimeline({ jobs, dayStart, peakWindow, status, peakBefore, peakAfter }: {
  jobs: TimelineJob[]; dayStart: string; peakWindow: [string, string]; status: "draft" | "accepted" | "rejected";
  peakBefore: number; peakAfter: number;
}) {
  const { t } = useTranslation("scheduler");
  const f = useFormat();
  const root = useRef<HTMLDivElement>(null);
  const peakRef = useRef<HTMLSpanElement>(null);
  const [show, setShow] = useState<"usual" | "planned">(status === "accepted" ? "planned" : "usual");
  const capture = useFlipList(root, ".job-block", [show]);
  const [counting, setCounting] = useState(false);

  // accepted while on screen: record where the blocks are, then move them
  useEffect(() => {
    if (status === "accepted" && show !== "planned") {
      capture();
      setCounting(true);
      setShow("planned");
    }
  }, [status, show, capture]);

  useGSAP(() => {
    if (!counting || !peakRef.current) return;
    const mm = gsap.matchMedia();
    mm.add(MOTION_QUERIES, (ctx) => {
      if (ctx.conditions?.reduce) return;
      const n = { v: peakBefore };
      // start from the old peak in this frame, before the first tween tick
      if (peakRef.current) peakRef.current.textContent = f.num(peakBefore, 0);
      gsap.to(n, { v: peakAfter, duration: DURATION.enter, ease: EASE.enter,
        onUpdate: () => { if (peakRef.current) peakRef.current.textContent = f.num(n.v, 0); } });
    });
  }, { scope: root, dependencies: [counting] });

  const t0 = new Date(dayStart).getTime();
  const pct = (iso: string) => Math.min(100, Math.max(0, ((new Date(iso).getTime() - t0) / 86_400_000) * 100));
  const hour = (hhmm: string) => ((Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))) / 1440) * 100;
  const [p0, p1] = peakWindow.map(hour);
  const lanes = [...jobs.reduce((m, j) => m.set(j.name, [...(m.get(j.name) ?? []), j]), new Map<string, TimelineJob[]>())];
  const at = (j: TimelineJob, which: "usual" | "planned") => {
    const len = new Date(j.end_at).getTime() - new Date(j.start_at).getTime();
    const start = which === "planned" || !j.usual_start_at ? j.start_at : j.usual_start_at;
    const left = pct(start);
    const end = Math.min(100, left + (len / 86_400_000) * 100);
    return { left: `${left}%`, width: `${Math.max(0.6, end - left)}%` };
  };
  const other = show === "planned" ? "usual" : "planned";

  return (
    <div ref={root}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm text-ink-600">{show === "planned" ? t("timeline.showing_planned") : t("timeline.showing_usual")}</p>
        <p className="font-ledger text-sm text-ink-900">
          {t("timeline.peak")}{" "}
          <span ref={peakRef} className="tabular-nums">{f.num(show === "planned" ? peakAfter : peakBefore, 0)}</span> {t("common:units.kW")}
        </p>
      </div>
      <div role="img" aria-label={t("timeline.label")}>
        {/* hours */}
        <div aria-hidden="true" className="relative ml-0 h-5 text-[0.6875rem] text-ink-500 sm:ml-44">
          {[0, 6, 12, 18, 24].map((h) => (
            <span key={h} className="absolute -translate-x-1/2 font-ledger" style={{ left: `${(h / 24) * 100}%` }}>{f.clock(`${String(h).padStart(2, "0")}:00`)}</span>
          ))}
        </div>
        <ul className="space-y-2">
          {lanes.map(([name, chunks]) => (
            <li key={name} className="sm:grid sm:grid-cols-[11rem_minmax(0,1fr)] sm:items-center sm:gap-x-0">
              <span className="mb-1 block text-sm text-ink-800 sm:mb-0 sm:pr-3">{name}</span>
              <span className="relative block h-7 rounded-[6px] bg-cotton">
                <span aria-hidden="true" className="absolute inset-y-0 rounded-[4px]" style={{ left: `${p0}%`, width: `${p1 - p0}%`, background: "rgb(242 161 0 / 0.18)" }} />
                {chunks.filter((j) => j.moved && j.usual_start_at).map((j) => (
                  <span key={`g-${j.id}`} aria-hidden="true" className="absolute inset-y-1 rounded-[4px] border border-dashed border-ink-400" style={at(j, other)} />
                ))}
                {chunks.map((j) => (
                  <span key={j.id} data-flip-id={j.id} aria-hidden="true"
                    className={`job-block absolute inset-y-1 rounded-[4px] ${show === "planned" ? "bg-brand-600" : j.moved ? "bg-ink-500" : "bg-brand-600"}`} style={at(j, show)} />
                ))}
              </span>
            </li>
          ))}
        </ul>
        <ul aria-hidden="true" className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-600 sm:ml-44">
          <li className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-5 rounded-[3px] bg-brand-600" />{show === "planned" ? t("timeline.planned") : t("timeline.usual")}</li>
          <li className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-5 rounded-[3px] border border-dashed border-ink-400" />{show === "planned" ? t("timeline.usual") : t("timeline.planned")}</li>
          <li className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-5 rounded-[3px]" style={{ background: "rgb(242 161 0 / 0.18)" }} />{t("timeline.peak_band")}</li>
        </ul>
      </div>
    </div>
  );
}
