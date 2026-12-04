import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "GreenThread", template: "%s · GreenThread" },
  description: "Factory energy, emissions and signed carbon passports for garment orders.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
