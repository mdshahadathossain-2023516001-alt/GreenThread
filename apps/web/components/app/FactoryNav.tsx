"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslation } from "react-i18next";
import { useFactory } from "./FactoryContext";

export function FactoryNav() {
  const { t } = useTranslation("common");
  const f = useFactory();
  const path = usePathname();
  const base = `/app/f/${f.id}`;
  const tabs = [
    { href: base, label: t("nav.dashboard"), show: true },
    { href: `${base}/orders`, label: t("nav.orders"), show: f.canOrders },
    { href: `${base}/uploads`, label: t("nav.uploads"), show: f.canEnergy },
    { href: `${base}/scheduler`, label: t("nav.scheduler"), show: true },
    { href: `${base}/assistant`, label: t("nav.assistant"), show: true },
    { href: `${base}/knowledge`, label: t("nav.knowledge"), show: true },
    { href: `${base}/audit`, label: t("nav.audit"), show: f.canAudit },
    { href: `${base}/settings`, label: t("nav.settings"), show: true },
  ].filter((x) => x.show);
  return (
    <nav aria-label={t("nav.label")} className="-mx-4 overflow-x-auto px-4">
      <ul className="flex min-w-max gap-1 border-b border-ink-200">
        {tabs.map((x) => {
          const active = x.href === base ? path === base : path.startsWith(x.href);
          return (
            <li key={x.href}>
              <Link href={x.href} aria-current={active ? "page" : undefined}
                className={`block border-b-2 px-3 py-2 text-sm font-medium ${active ? "border-accent-500 text-brand-800" : "border-transparent text-ink-600 hover:text-brand-800"}`}>
                {x.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
