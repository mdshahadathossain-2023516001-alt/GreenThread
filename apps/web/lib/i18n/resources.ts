// Translation files, bundled (they are small). One JSON file per page namespace.
import type { Locale, Namespace } from "./config";
import enAssistant from "@/locales/en/assistant.json";
import enAuth from "@/locales/en/auth.json";
import enCommon from "@/locales/en/common.json";
import enDashboard from "@/locales/en/dashboard.json";
import enKnowledge from "@/locales/en/knowledge.json";
import enOrders from "@/locales/en/orders.json";
import enPassport from "@/locales/en/passport.json";
import enScheduler from "@/locales/en/scheduler.json";
import enSettings from "@/locales/en/settings.json";

type Dict = { [key: string]: string | Dict };

export const resources: Record<Locale, Record<Namespace, Dict>> = {
  en: {
    common: enCommon, auth: enAuth, dashboard: enDashboard, orders: enOrders, scheduler: enScheduler,
    assistant: enAssistant, knowledge: enKnowledge, settings: enSettings, passport: enPassport,
  },
  // Bangla is added in phase E; until then it falls back to English.
  bn: {} as Record<Namespace, Dict>,
};
