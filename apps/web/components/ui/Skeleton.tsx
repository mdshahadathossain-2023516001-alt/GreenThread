"use client";

import { useTranslation } from "react-i18next";

/** A placeholder block with the size of the content that is coming, so the page
 *  does not jump when it arrives. Decorative; wrap a group in <SkeletonGroup>,
 *  which tells screen readers that the content is loading. Pulses with opacity
 *  only, and stays still under reduced motion. */
export function Skeleton({ className = "h-4 w-24" }: { className?: string }) {
  return <span aria-hidden="true" className={`block animate-pulse rounded bg-ink-100 ${className}`} />;
}

export function SkeletonGroup({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const { t } = useTranslation("common");
  return (
    <div role="status" aria-busy="true" className={className}>
      <span className="sr-only">{t("loading")}</span>
      {children}
    </div>
  );
}

/** A few lines of text that are loading. */
export function SkeletonText({ lines = 3 }: { lines?: number }) {
  return (
    <SkeletonGroup className="space-y-2">
      {Array.from({ length: lines }, (_, i) => <Skeleton key={i} className={`h-3.5 ${i === lines - 1 ? "w-2/3" : "w-full"}`} />)}
    </SkeletonGroup>
  );
}
