export const LOCALES = ["en", "bn"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "gt_lang";
// one namespace per page, plus shared UI text
export const NAMESPACES = ["common", "auth", "dashboard", "orders", "scheduler", "assistant", "knowledge", "settings", "passport", "uploads", "audit", "admin"] as const;
export type Namespace = (typeof NAMESPACES)[number];
// translated on the server only (getT), never shipped in the client bundle
export const SERVER_ONLY_NAMESPACES = ["landing"] as const;
export type ServerNamespace = Namespace | (typeof SERVER_ONLY_NAMESPACES)[number];

export function isLocale(v: unknown): v is Locale {
  return typeof v === "string" && (LOCALES as readonly string[]).includes(v);
}

/** Intl locale for numbers and dates: Bangla digits and month names in Bangla mode. */
export function intlLocale(locale: Locale): string {
  return locale === "bn" ? "bn-BD" : "en-GB";
}
