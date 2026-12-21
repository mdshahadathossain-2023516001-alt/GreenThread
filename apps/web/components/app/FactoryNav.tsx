"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/components/ui";
import { FOCUS } from "@/components/ui/styles";
import { useFactory } from "./FactoryContext";

function useTabs() {
  const { t } = useTranslation("common");
  const f = useFactory();
  const path = usePathname();
  const base = `/app/f/${f.id}`;
  return [
    { href: base, label: t("nav.dashboard"), show: true },
    { href: `${base}/orders`, label: t("nav.orders"), show: f.canOrders },
    { href: `${base}/uploads`, label: t("nav.uploads"), show: f.canEnergy },
    { href: `${base}/scheduler`, label: t("nav.scheduler"), show: true },
    { href: `${base}/assistant`, label: t("nav.assistant"), show: true },
    { href: `${base}/knowledge`, label: t("nav.knowledge"), show: true },
    { href: `${base}/audit`, label: t("nav.audit"), show: f.canAudit },
    { href: `${base}/settings`, label: t("nav.settings"), show: true },
  ].filter((x) => x.show).map((x) => ({ ...x, active: x.href === base ? path === base : path.startsWith(x.href) }));
}

/** Desktop: the factory's name and role, then its sections down the left. The
 *  current section has the saffron edge (the selected item). */
export function FactoryRail() {
  const { t } = useTranslation("common");
  const f = useFactory();
  const tabs = useTabs();
  return (
    <aside className="hidden md:block">
      <div className="sticky top-20 space-y-6">
        <div>
          <p className="ledger text-ink-500">{t("shell.factory")}</p>
          <p className="mt-1 font-semibold leading-snug text-ink-900">{f.name}</p>
          <p className="text-sm text-ink-600">{t(`roles.${f.role}`)}</p>
        </div>
        <nav aria-label={t("nav.label")}>
          <ul className="space-y-0.5">
            {tabs.map((x, i) => (
              <li key={x.href}>
                <Link href={x.href} aria-current={x.active ? "page" : undefined}
                  className={`flex items-baseline gap-3 rounded-card border-l-2 px-3 py-2 text-sm transition-colors ${FOCUS} ${x.active ? "border-accent-500 bg-white font-medium text-brand-900" : "border-transparent text-ink-700 hover:bg-white/70 hover:text-brand-800"}`}>
                  <span aria-hidden="true" className="font-ledger text-[0.6875rem] text-ink-400">{String(i + 1).padStart(2, "0")}</span>
                  {x.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </aside>
  );
}

/** Phones: a bar fixed to the bottom with the first four sections and "More",
 *  which lists every section in a dialog. Labels wrap, so Bangla fits. */
export function FactoryBottomBar() {
  const { t } = useTranslation("common");
  const tabs = useTabs();
  const [open, setOpen] = useState(false);
  const first = tabs.slice(0, 4);
  const moreActive = tabs.slice(4).some((x) => x.active);
  const item = (active: boolean) =>
    `flex min-h-14 flex-col items-center justify-center gap-1 px-1 text-center text-[0.6875rem] leading-tight ${FOCUS} ${active ? "font-semibold text-brand-900" : "text-ink-600"}`;
  const bar = (active: boolean) => <span aria-hidden="true" className={`h-0.5 w-6 rounded-full ${active ? "bg-accent-500" : "bg-transparent"}`} />;
  return (
    <>
      <nav aria-label={t("nav.label")} className="fixed inset-x-0 bottom-0 z-20 border-t border-ink-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        <ul className="grid grid-cols-5">
          {first.map((x) => (
            <li key={x.href}>
              <Link href={x.href} aria-current={x.active ? "page" : undefined} className={item(x.active)}>{bar(x.active)}{x.label}</Link>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className={`w-full ${item(moreActive)}`}>{bar(moreActive)}{t("nav.more")}</button>
          </li>
        </ul>
      </nav>
      <Dialog open={open} onClose={() => setOpen(false)} title={t("nav.all_sections")}>
        <ul className="-mx-2 space-y-0.5">
          {tabs.map((x) => (
            <li key={x.href}>
              <Link href={x.href} onClick={() => setOpen(false)} aria-current={x.active ? "page" : undefined}
                className={`block rounded-card border-l-2 px-3 py-2.5 ${FOCUS} ${x.active ? "border-accent-500 bg-cotton font-medium text-brand-900" : "border-transparent text-ink-800 hover:bg-cotton"}`}>
                {x.label}
              </Link>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}
