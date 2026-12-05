"use client";

import { useTranslation } from "react-i18next";
import { intlLocale, isLocale, DEFAULT_LOCALE } from "./i18n/config";

/** Locale-aware formatting: Intl.NumberFormat/DateTimeFormat('bn-BD') in Bangla mode. */
export function useFormat(timeZone = "Asia/Dhaka") {
  const { i18n } = useTranslation();
  const loc = intlLocale(isLocale(i18n.language) ? i18n.language : DEFAULT_LOCALE);
  const num = (v: number | null | undefined, digits = 0) =>
    v == null || !Number.isFinite(v) ? "–" : new Intl.NumberFormat(loc, { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(v);
  const compact = (v: number | null | undefined) =>
    v == null || !Number.isFinite(v) ? "–" : new Intl.NumberFormat(loc, { notation: "compact", maximumFractionDigits: 1 }).format(v);
  const pct = (v: number | null | undefined, digits = 1) =>
    v == null || !Number.isFinite(v) ? "–" : new Intl.NumberFormat(loc, { style: "percent", maximumFractionDigits: digits }).format(v);
  const date = (v: string | Date | null | undefined, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) =>
    v == null ? "–" : new Intl.DateTimeFormat(loc, { timeZone, ...opts }).format(new Date(v));
  const time = (v: string | Date | null | undefined) =>
    v == null ? "–" : new Intl.DateTimeFormat(loc, { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(v));
  const dateTime = (v: string | Date | null | undefined) =>
    date(v, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  /** A stored time of day ("05:00:00") shown as HH:MM, with Bangla digits in Bangla mode. */
  const clock = (v: string | null | undefined) => (v == null ? "–" : digits(v.slice(0, 5)));
  const digits = (s: string) => (loc.startsWith("bn") ? s.replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]) : s);
  return { num, compact, pct, date, time, dateTime, clock, digits, locale: loc };
}
