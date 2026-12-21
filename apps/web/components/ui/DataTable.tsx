"use client";

import { useRef } from "react";
import { useStaggerList } from "@/lib/motion/hooks";
import { Skeleton, SkeletonGroup } from "./Skeleton";

export type Column<T> = { key: string; header: string; render: (row: T) => React.ReactNode; numeric?: boolean };

/** Mobile-first table: scrolls sideways inside its card, never the page. Hairline
 *  rows; figures right-aligned in the ledger font with tabular digits.
 *  `loading` shows placeholder rows with the real columns; new rows fade in. */
export function DataTable<T>({ columns, rows, rowKey, caption, empty, loading = false, loadingRows = 4 }: {
  columns: Column<T>[]; rows: T[]; rowKey: (row: T, i: number) => string; caption?: string; empty?: React.ReactNode;
  loading?: boolean; loadingRows?: number;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  // rows that arrive (first load, "load more", a refresh) fade in with a short stagger
  useStaggerList(body, ":scope > tr", [loading ? "" : rows.map((r, i) => rowKey(r, i)).join()]);
  if (!loading && !rows.length && empty) return <>{empty}</>;
  const table = (
    <table className="w-full min-w-max border-collapse text-sm">
      {caption && <caption className="sr-only">{caption}</caption>}
      <thead>
        <tr className="border-b border-ink-200 text-left">
          {columns.map((c) => (
            <th key={c.key} scope="col" className={`px-2 py-2 text-xs font-medium text-ink-600 ${c.numeric ? "text-right" : ""}`}>{c.header}</th>
          ))}
        </tr>
      </thead>
      <tbody ref={body}>
        {loading
          ? Array.from({ length: loadingRows }, (_, i) => (
            <tr key={i} className="border-b border-ink-100 last:border-0">
              {columns.map((c) => (
                <td key={c.key} className="px-2 py-2.5"><Skeleton className={`h-3.5 ${c.numeric ? "ml-auto w-12" : "w-24"}`} /></td>
              ))}
            </tr>
          ))
          : rows.map((r, i) => (
            <tr key={rowKey(r, i)} className="border-b border-ink-100 transition-colors last:border-0 hover:bg-cotton">
              {columns.map((c) => (
                <td key={c.key} className={`px-2 py-2 text-ink-800 ${c.numeric ? "text-right font-ledger tabular-nums" : ""}`}>{c.render(r)}</td>
              ))}
            </tr>
          ))}
      </tbody>
    </table>
  );
  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      {loading ? <SkeletonGroup>{table}</SkeletonGroup> : table}
    </div>
  );
}
