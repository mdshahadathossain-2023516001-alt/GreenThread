// Light and dark mode (docs/ui-redesign, phase 7). The page follows the device's
// setting unless the person picks Light or Dark in the user menu; that choice is a
// browser cookie, read on the server (lib/theme-server.ts) so <html data-theme> is
// right in the first paint. Nothing is stored server-side. Colours: app/globals.css.
export const THEME_COOKIE = "gt_theme";
export type ThemeChoice = "system" | "light" | "dark";
export const THEME_CHOICES: ThemeChoice[] = ["system", "light", "dark"];

/** A cookie value that sets the theme; anything else means "follow the device". */
export function isTheme(v: unknown): v is "light" | "dark" {
  return v === "light" || v === "dark";
}
