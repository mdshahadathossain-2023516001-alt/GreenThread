"use client";

import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { gsap } from "@/lib/motion/gsap";
import { useMotion } from "@/lib/motion/hooks";
import { DURATION, EASE, SETTLE_Y } from "@/lib/motion/tokens";
import { Button } from "./Button";
import { FOCUS } from "./styles";

/** A modal dialog on the native <dialog>: the page behind is inert, focus stays
 *  inside and returns to the opener on close, Escape closes it. It settles in from
 *  below (a fade under reduced motion). */
export function Dialog({ open, onClose, title, description, children, actions }: {
  open: boolean; onClose: () => void; title: React.ReactNode; description?: React.ReactNode;
  children?: React.ReactNode; actions?: React.ReactNode;
}) {
  const { t } = useTranslation("common");
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // the browser focuses the first focusable element (or one marked autoFocus); keep focus inside
      if (!d.contains(document.activeElement)) d.querySelector<HTMLElement>("[autofocus], button, input, select, textarea, a[href]")?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  useMotion(ref, (mode) => {
    if (!open || !ref.current) return;
    gsap.from(ref.current, mode === "reduce"
      ? { opacity: 0, duration: DURATION.reduced }
      // opacity, not autoAlpha: hidden content could not take focus when the dialog opens
      : { opacity: 0, y: SETTLE_Y, duration: DURATION.hover, ease: EASE.enter });
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-desc` : undefined}
      onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-card border border-ink-200 bg-white p-0 text-left text-ink-900 backdrop:bg-ink-900/40">
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 id={`${id}-title`} className="text-h3 font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label={t("close")}
            className={`-m-1 rounded-card p-1 text-ink-500 hover:bg-ink-100 hover:text-ink-900 ${FOCUS}`}>
            <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          </button>
        </div>
        {description && <p id={`${id}-desc`} className="mt-2 text-sm text-ink-600">{description}</p>}
        {children && <div className="mt-4">{children}</div>}
        {actions && <div className="mt-5 flex flex-wrap justify-end gap-2">{actions}</div>}
      </div>
    </dialog>
  );
}

/** "Are you sure?" with Cancel and a confirm button (red for destructive actions).
 *  A drop-in for window.confirm that is translated and styled. Cancel has the first
 *  focus, so pressing Enter by habit never deletes anything. */
export function ConfirmDialog({ open, onClose, onConfirm, title, description, confirmLabel, destructive = false, busy = false }: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: React.ReactNode; description?: React.ReactNode;
  confirmLabel?: string; destructive?: boolean; busy?: boolean;
}) {
  const { t } = useTranslation("common");
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description}
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={busy} autoFocus>{t("dialog.cancel")}</Button>
        <Button variant={destructive ? "danger" : "primary"} onClick={onConfirm} loading={busy}>{confirmLabel ?? t("dialog.confirm")}</Button>
      </>} />
  );
}
