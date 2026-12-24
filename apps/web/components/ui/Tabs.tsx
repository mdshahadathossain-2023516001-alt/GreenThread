"use client";

import { useId, useRef, useState } from "react";
import { FOCUS } from "./styles";

export type TabItem = { id: string; label: React.ReactNode; content: React.ReactNode };

/** Accessible tabs (WAI-ARIA tabs pattern): arrow keys, Home and End move between
 *  tabs, only the selected tab is in the Tab order, and panels stay mounted (hidden)
 *  so their state survives switching. The selected tab has the saffron underline.
 *  Controlled with `value` and `onChange`, or uncontrolled. */
export function Tabs({ items, value, onChange, label, className = "" }: {
  items: TabItem[]; value?: string; onChange?: (id: string) => void; label: string; className?: string;
}) {
  const base = useId();
  const [inner, setInner] = useState(items[0]?.id);
  const current = value ?? inner;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const select = (id: string) => {
    if (value === undefined) setInner(id);
    onChange?.(id);
  };
  function onKey(e: React.KeyboardEvent, i: number) {
    const last = items.length - 1;
    const next = e.key === "ArrowRight" ? (i === last ? 0 : i + 1) : e.key === "ArrowLeft" ? (i === 0 ? last : i - 1)
      : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (next === null) return;
    e.preventDefault();
    select(items[next].id);
    refs.current[next]?.focus();
  }
  return (
    <div className={className}>
      {/* scrolls sideways on phones; y is hidden because the tabs overlap the border by 1 px,
          which would otherwise show a vertical scrollbar where scrollbars take up space */}
      <div role="tablist" aria-label={label} className="-mx-4 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line px-4 sm:mx-0 sm:px-0">
        {items.map((it, i) => {
          const on = it.id === current;
          return (
            <button key={it.id} ref={(el) => { refs.current[i] = el; }} type="button" role="tab" id={`${base}-tab-${it.id}`}
              aria-selected={on} aria-controls={`${base}-panel-${it.id}`} tabIndex={on ? 0 : -1}
              onClick={() => select(it.id)} onKeyDown={(e) => onKey(e, i)}
              className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors ${FOCUS} ${on ? "border-accent-500 text-heading-2" : "border-transparent text-muted hover:border-line-strong hover:text-heading-2"}`}>
              {it.label}
            </button>
          );
        })}
      </div>
      {items.map((it) => (
        <div key={it.id} role="tabpanel" id={`${base}-panel-${it.id}`} aria-labelledby={`${base}-tab-${it.id}`}
          hidden={it.id !== current} tabIndex={0} className={`pt-4 ${FOCUS} rounded-card`}>
          {it.content}
        </div>
      ))}
    </div>
  );
}
