"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FOCUS } from "@/components/ui/styles";
import { SignOut } from "./SignOut";

/** The signed-in user's menu in the top bar: who is signed in, and sign out.
 *  Escape or a click outside closes it, and focus goes back to the button. */
export function UserMenu({ email }: { email: string }) {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    const onClick = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onClick); };
  }, [open]);
  return (
    <div ref={root} className="relative">
      <button ref={button} type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}
        className={`flex size-9 items-center justify-center rounded-full bg-brand-50 font-semibold text-brand-800 ring-1 ring-brand-200 hover:bg-brand-100 ${FOCUS}`}>
        <span className="sr-only">{t("shell.account")}</span>
        <span aria-hidden="true">{email.slice(0, 1).toUpperCase()}</span>
      </button>
      {open && (
        <div id={id} className="absolute right-0 top-11 z-30 w-64 max-w-[calc(100vw-2rem)] rounded-card border border-ink-200 bg-white p-3 shadow-sm">
          <p className="text-xs text-ink-500">{t("shell.signed_in_as")}</p>
          <p className="break-all text-sm font-medium text-ink-900">{email}</p>
          <div className="mt-3 border-t border-ink-100 pt-2">
            <SignOut className={`w-full rounded-card px-2 py-2 text-left text-sm text-ink-800 hover:bg-cotton ${FOCUS}`} />
          </div>
        </div>
      )}
    </div>
  );
}
