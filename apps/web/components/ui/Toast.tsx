"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Reveal } from "@/components/motion/Reveal";
import { FOCUS } from "./styles";

export type ToastTone = "saved" | "info" | "error";
type Toast = { id: number; tone: ToastTone; text: string };
const Ctx = createContext<((text: string, tone?: ToastTone) => void) | null>(null);

const EDGE: Record<ToastTone, string> = {
  saved: "border-l-accent-500",   // saffron: something was saved or verified
  info: "border-l-brand-500",
  error: "border-l-alert-500",
};
const ICON: Record<ToastTone, string> = { saved: "✓", info: "•", error: "✕" };
const TTL = 6000;

/** Short notes after an action ("Saved", "Could not save"). Announced through
 *  aria-live (errors assertively); each closes itself after a few seconds, but not
 *  while the pointer or keyboard focus is on it. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setToasts((xs) => xs.filter((x) => x.id !== id)), []);
  const show = useCallback((text: string, tone: ToastTone = "saved") => {
    setToasts((xs) => [...xs.slice(-2), { id: next.current++, tone, text }]);
  }, []);
  const { t } = useTranslation("common");
  const polite = toasts.filter((x) => x.tone !== "error");
  const urgent = toasts.filter((x) => x.tone === "error");
  return (
    <Ctx.Provider value={show}>
      {children}
      <div aria-label={t("toast.region")} className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 sm:items-end">
        <div role="status" aria-live="polite" className="flex w-full flex-col items-center gap-2 sm:items-end">
          {polite.map((x) => <ToastItem key={x.id} toast={x} onDismiss={dismiss} />)}
        </div>
        <div role="alert" aria-live="assertive" className="flex w-full flex-col items-center gap-2 sm:items-end">
          {urgent.map((x) => <ToastItem key={x.id} toast={x} onDismiss={dismiss} />)}
        </div>
      </div>
    </Ctx.Provider>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const { t } = useTranslation("common");
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => onDismiss(toast.id), TTL);
    return () => clearTimeout(timer);
  }, [held, toast.id, onDismiss]);
  return (
    <Reveal className="pointer-events-auto w-full max-w-sm">
      <div onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}
        className={`flex items-start gap-3 rounded-card border border-l-4 border-ink-200 bg-white p-3 text-sm text-ink-900 shadow-sm ${EDGE[toast.tone]}`}>
        <span aria-hidden="true" className={toast.tone === "error" ? "text-alert-600" : toast.tone === "saved" ? "text-accent-700" : "text-brand-700"}>{ICON[toast.tone]}</span>
        <p className="min-w-0 flex-1">{toast.text}</p>
        <button type="button" onClick={() => onDismiss(toast.id)} aria-label={t("toast.dismiss")}
          className={`-m-1 rounded-card p-1 text-ink-500 hover:bg-ink-100 hover:text-ink-900 ${FOCUS}`}>
          <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        </button>
      </div>
    </Reveal>
  );
}

/** show(text, tone?) from any client component under <ToastProvider>. */
export function useToast() {
  const show = useContext(Ctx);
  if (!show) throw new Error("useToast outside <ToastProvider>");
  return show;
}
