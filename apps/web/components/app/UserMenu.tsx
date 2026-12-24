"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FOCUS } from "@/components/ui/styles";
import { THEME_CHOICES } from "@/lib/theme";
import { setThemeChoice, useThemeChoice } from "@/lib/theme-client";
import { SignOut } from "./SignOut";

/** The signed-in user's menu in the top bar: who is signed in, light or dark, and sign out.
 *  Escape or a click outside closes it, and focus goes back to the button. */
export function UserMenu({ email, platformAdmin = false }: { email: string; platformAdmin?: boolean }) {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const theme = useThemeChoice();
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
        className={`flex size-9 items-center justify-center rounded-full bg-tint-brand font-semibold text-heading-2 ring-1 ring-edge-brand hover:bg-tint-brand-2 ${FOCUS}`}>
        <span className="sr-only">{t("shell.account")}</span>
        <span aria-hidden="true">{email.slice(0, 1).toUpperCase()}</span>
      </button>
      {open && (
        <div id={id} className="absolute right-0 top-11 z-30 w-64 max-w-[calc(100vw-2rem)] rounded-card border border-line bg-surface p-3 shadow-sm">
          <p className="text-xs text-subtle">{t("shell.signed_in_as")}</p>
          <p className="break-all text-sm font-medium text-fg">{email}</p>
          <fieldset className="mt-3 border-t border-line-soft pt-3">
            <legend className="float-left mb-1.5 text-xs text-subtle">{t("theme.label")}</legend>
            <div className="clear-both grid grid-cols-3 gap-1 rounded-card bg-sunken p-1">
              {THEME_CHOICES.map((c) => (
                <label key={c} title={c === "system" ? t("theme.system_hint") : undefined}
                  className="cursor-pointer rounded-[6px] px-1 py-1.5 text-center text-sm text-fg-3 has-[:checked]:bg-surface has-[:checked]:font-medium has-[:checked]:text-fg has-[:checked]:shadow-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-focus">
                  <input type="radio" name={`${id}-theme`} value={c} checked={theme === c} onChange={() => setThemeChoice(c)} className="sr-only" />
                  {t(`theme.${c}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="mt-3 border-t border-line-soft pt-2">
            {platformAdmin && (
              <>
                <Link href="/app/admin/users" onClick={() => setOpen(false)} className={`block rounded-card px-2 py-2 text-sm text-fg-2 hover:bg-canvas ${FOCUS}`}>{t("shell.users")}</Link>
                <Link href="/app/admin/buyer-orgs" onClick={() => setOpen(false)} className={`block rounded-card px-2 py-2 text-sm text-fg-2 hover:bg-canvas ${FOCUS}`}>{t("shell.buyer_orgs")}</Link>
              </>
            )}
            <SignOut className={`w-full rounded-card px-2 py-2 text-left text-sm text-fg-2 hover:bg-canvas ${FOCUS}`} />
          </div>
        </div>
      )}
    </div>
  );
}
