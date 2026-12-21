"use client";

import { useRef } from "react";
import { useMediaQuery } from "@/lib/motion/chart";
import { useStaggerList } from "@/lib/motion/hooks";
import { Skeleton, SkeletonGroup } from "./Skeleton";

export type Column<T> = { key: string; header: string; render: (row: T) => React.ReactNode; numeric?: boolean };

/** Tables. Desktop: hairline rows, figures right-aligned in the ledger font with
 *  tabular digits. Phones (under 640 px): each row becomes a card, the first column
 *  as its title and the others as labelled fields, so nothing hides off to the side;
 *  columns with no header (row actions) sit at the card's foot. `mobile="scroll"`
 *  keeps the table on phones, scrolling sideways inside its card (long data tables
 *  behind charts). `loading` shows placeholder rows; new rows fade in. */
export function DataTable<T>({ columns, rows, rowKey, caption, empty, loading = false, loadingRows = 4, mobile = "cards" }: {
  columns: Column<T>[]; rows: T[]; rowKey: (row: T, i: number) => string; caption?: string; empty?: React.ReactNode;
  loading?: boolean; loadingRows?: number; mobile?: "cards" | "scroll";
}) {
  const list = useRef<HTMLElement>(null);
  const cards = useMediaQuery("(max-width: 639.98px)") && mobile === "cards";
  // rows that arrive (first load, "load more", a refresh) fade in with a short stagger
  useStaggerList(list, ":scope > *", [loading ? "" : rows.map((r, i) => rowKey(r, i)).join(), cards]);
  if (!loading && !rows.length && empty) return <>{empty}</>;

  if (cards) {
    const [title, ...rest] = columns;
    const fields = rest.filter((c) => c.header);
    const actions = rest.filter((c) => !c.header);
    const body = loading
      ? Array.from({ length: Math.min(loadingRows, 3) }, (_, i) => (
        <li key={i} className="space-y-2 py-3">
          <Skeleton className="h-4 w-32" />
          <div className="grid grid-cols-2 gap-2">{fields.slice(0, 4).map((c) => <Skeleton key={c.key} className="h-8 w-full" />)}</div>
        </li>
      ))
      : rows.map((r, i) => {
        // fields with nothing to show are left out of the card, not shown as bare labels
        const shown = fields.map((c) => [c, c.render(r)] as const).filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false);
        return (
        <li key={rowKey(r, i)} className="py-3">
          <div className="min-w-0 break-words font-medium text-fg">{title.render(r)}</div>
          {shown.length > 0 && (
            // two fields to a row; an odd last one takes the full width (long badges, Bangla)
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm [&>div:last-child:nth-child(odd)]:col-span-2">
              {shown.map(([c, v]) => (
                <div key={c.key} className="min-w-0">
                  <dt className="text-xs text-muted">{c.header}</dt>
                  <dd className={`mt-0.5 break-words text-fg-2 ${c.numeric ? "font-ledger tabular-nums" : ""}`}>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {actions.length > 0 && <div className="mt-2 flex flex-wrap justify-end gap-2">{actions.map((c) => <div key={c.key}>{c.render(r)}</div>)}</div>}
        </li>
        );
      });
    const ul = (
      <ul ref={list as React.RefObject<HTMLUListElement>} aria-label={caption} className="divide-y divide-line-soft">
        {body}
      </ul>
    );
    return loading ? <SkeletonGroup>{ul}</SkeletonGroup> : ul;
  }

  const table = (
    <table className="w-full min-w-max border-collapse text-sm">
      {caption && <caption className="sr-only">{caption}</caption>}
      <thead>
        <tr className="border-b border-line text-left">
          {columns.map((c) => (
            <th key={c.key} scope="col" className={`px-2 py-2 text-xs font-medium text-muted ${c.numeric ? "text-right" : ""}`}>{c.header}</th>
          ))}
        </tr>
      </thead>
      <tbody ref={list as React.RefObject<HTMLTableSectionElement>}>
        {loading
          ? Array.from({ length: loadingRows }, (_, i) => (
            <tr key={i} className="border-b border-line-soft last:border-0">
              {columns.map((c) => (
                <td key={c.key} className="px-2 py-2.5"><Skeleton className={`h-3.5 ${c.numeric ? "ml-auto w-12" : "w-24"}`} /></td>
              ))}
            </tr>
          ))
          : rows.map((r, i) => (
            <tr key={rowKey(r, i)} className="border-b border-line-soft transition-colors last:border-0 hover:bg-canvas">
              {columns.map((c) => (
                <td key={c.key} className={`px-2 py-2 text-fg-2 ${c.numeric ? "text-right font-ledger tabular-nums" : ""}`}>{c.render(r)}</td>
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
