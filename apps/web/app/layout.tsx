import type { Metadata } from "next";
import { Fraunces, JetBrains_Mono, Noto_Sans, Noto_Sans_Bengali, Noto_Serif_Bengali } from "next/font/google";
import { getLocale } from "@/lib/i18n/server";
import { getTheme } from "@/lib/theme-server";
import "./globals.css";

// Fonts (docs/greenthread-frontend-plan.md, "Type"): self-hosted by next/font with
// size-adjusted fallbacks, so text does not shift when they arrive. The UI fonts
// preload; display and ledger fonts load when a page first uses them.
// globals.css combines them into --font-ui, --font-display and --font-ledger.
const notoSans = Noto_Sans({ subsets: ["latin"], variable: "--font-noto-sans", display: "swap" });
const notoBengali = Noto_Sans_Bengali({ subsets: ["bengali"], variable: "--font-noto-bengali", display: "swap" });
const fraunces = Fraunces({ subsets: ["latin"], variable: "--font-fraunces", display: "swap", preload: false });
const notoSerifBengali = Noto_Serif_Bengali({ subsets: ["bengali"], variable: "--font-noto-serif-bengali", display: "swap", preload: false });
const jetbrains = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap", preload: false });
const fontVars = [notoSans, notoBengali, fraunces, notoSerifBengali, jetbrains].map((f) => f.variable).join(" ");

export const metadata: Metadata = {
  title: { default: "GreenThread", template: "%s · GreenThread" },
  description: "Factory energy, emissions and signed carbon passports for garment orders.",
};

export const viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [locale, theme] = await Promise.all([getLocale(), getTheme()]);
  // data-theme only when the person chose one; otherwise CSS follows the device.
  // suppressHydrationWarning: the user menu changes it on the client without a reload.
  return (
    <html lang={locale} className={fontVars} data-theme={theme} suppressHydrationWarning>
      <body>
        {/* Client translations (I18nProvider) are added by the layouts and pages that
            use them, so pages translated on the server, like the public passport,
            do not load the i18n bundle. */}
        {children}
      </body>
    </html>
  );
}
