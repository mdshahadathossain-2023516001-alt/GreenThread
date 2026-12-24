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
import enUploads from "@/locales/en/uploads.json";
import enAdmin from "@/locales/en/admin.json";
import enAudit from "@/locales/en/audit.json";
import bnAssistant from "@/locales/bn/assistant.json";
import bnAuth from "@/locales/bn/auth.json";
import bnCommon from "@/locales/bn/common.json";
import bnDashboard from "@/locales/bn/dashboard.json";
import bnKnowledge from "@/locales/bn/knowledge.json";
import bnOrders from "@/locales/bn/orders.json";
import bnPassport from "@/locales/bn/passport.json";
import bnScheduler from "@/locales/bn/scheduler.json";
import bnSettings from "@/locales/bn/settings.json";
import bnUploads from "@/locales/bn/uploads.json";
import bnAdmin from "@/locales/bn/admin.json";
import bnAudit from "@/locales/bn/audit.json";

type Dict = { [key: string]: string | Dict };

export const resources: Record<Locale, Record<Namespace, Dict>> = {
  en: {
    common: enCommon, auth: enAuth, dashboard: enDashboard, orders: enOrders, scheduler: enScheduler,
    assistant: enAssistant, knowledge: enKnowledge, settings: enSettings, passport: enPassport, uploads: enUploads, audit: enAudit, admin: enAdmin,
  },
  bn: {
    common: bnCommon, auth: bnAuth, dashboard: bnDashboard, orders: bnOrders, scheduler: bnScheduler,
    assistant: bnAssistant, knowledge: bnKnowledge, settings: bnSettings, passport: bnPassport, uploads: bnUploads, audit: bnAudit, admin: bnAdmin,
  },
};
