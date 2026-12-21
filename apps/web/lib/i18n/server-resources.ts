// Translations for server-rendered pages: everything the client bundle has
// (resources.ts), plus namespaces only server components use. Those never reach
// the browser, which keeps public pages light (the passport's script budget).
import enLanding from "@/locales/en/landing.json";
import bnLanding from "@/locales/bn/landing.json";
import type { Locale, ServerNamespace } from "./config";
import { resources } from "./resources";

type Dict = { [key: string]: string | Dict };

export const serverResources: Record<Locale, Record<ServerNamespace, Dict>> = {
  en: { ...resources.en, landing: enLanding },
  bn: { ...resources.bn, landing: bnLanding },
};
