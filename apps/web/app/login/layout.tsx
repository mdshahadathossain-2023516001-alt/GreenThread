import { I18nProvider } from "@/components/I18nProvider";
import { getLocale } from "@/lib/i18n/server";

// The sign-in form translates on the client.
export default async function LoginLayout({ children }: { children: React.ReactNode }) {
  return <I18nProvider locale={await getLocale()}>{children}</I18nProvider>;
}
