import "server-only";
import { createInstance, type TFunction } from "i18next";
import { cookies } from "next/headers";
import { DEFAULT_LOCALE, LOCALE_COOKIE, NAMESPACES, SERVER_ONLY_NAMESPACES, isLocale, type Locale, type ServerNamespace } from "./config";
import { serverResources } from "./server-resources";

/** The viewer's language: the gt_lang cookie (kept in sync with profiles.preferred_language). */
export async function getLocale(): Promise<Locale> {
  const v = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(v) ? v : DEFAULT_LOCALE;
}

export async function getT(ns: ServerNamespace, locale?: Locale): Promise<{ t: TFunction; locale: Locale }> {
  const lng = locale ?? (await getLocale());
  const i18n = createInstance();
  await i18n.init({
    lng,
    fallbackLng: DEFAULT_LOCALE,
    resources: serverResources,
    ns: [...NAMESPACES, ...SERVER_ONLY_NAMESPACES],
    defaultNS: ns,
    interpolation: { escapeValue: false },
  });
  return { t: i18n.getFixedT(lng, ns), locale: lng };
}
