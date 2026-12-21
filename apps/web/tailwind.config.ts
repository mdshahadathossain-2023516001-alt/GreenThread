import type { Config } from "tailwindcss";

// GreenThread brand tokens. Screens use only these: the default Tailwind
// palette is replaced, not extended, so off-brand colours cannot creep in.
//   brand   deep green (primary actions, headings)
//   accent  saffron (highlights, the selected item)
//   alert   red (errors, destructive actions, alerts)
//   ink     neutrals for text, borders and surfaces
//   series  chart categories, in fixed order (validated for colour-vision
//           deficiency with the dataviz palette validator; follow the entity,
//           never its rank)
// Added by the redesign (docs/greenthread-frontend-plan.md); the tokens above are unchanged:
//   cotton  warm off-white paper for app screens
//   display / ledger fonts, fluid heading sizes, the 8 px card radius
// Fonts are loaded with next/font in app/layout.tsx and reach Tailwind through
// the CSS variables in app/globals.css.
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    colors: {
      transparent: "transparent",
      current: "currentColor",
      white: "#ffffff",
      brand: { 50: "#eef7f1", 100: "#d5ecdd", 200: "#a9d8ba", 500: "#1f7a4a", 600: "#17643c", 700: "#0f4d2e", 800: "#0b3b23", 900: "#072a19" },
      accent: { 50: "#fff7e6", 100: "#ffeabf", 400: "#f5b335", 500: "#f2a100", 600: "#c98400", 700: "#8f5e00" },
      alert: { 50: "#fdecec", 100: "#f9cfcf", 500: "#d93636", 600: "#b72a2a", 700: "#8c1f1f" },
      ink: { 50: "#f7f8f7", 100: "#eef0ee", 200: "#dde1de", 300: "#c4cac6", 400: "#9aa39d", 500: "#6b756f", 600: "#4d5651", 700: "#36403a", 800: "#222924", 900: "#141915" },
      series: { 1: "#257de0", 2: "#f47230", 3: "#00b894", 4: "#f2a600", 5: "#ee7fac", 6: "#008a17", 7: "#6a4ce2", 8: "#ec4647" },
      cotton: { DEFAULT: "#fbf9f4", 100: "#f4f0e6" },
      // Role tokens (phase 7, dark mode). Each is a CSS variable from app/globals.css:
      // in light mode it holds exactly the token named beside it, so light screens are
      // unchanged; in dark mode it holds a colour designed on ink.900 surfaces.
      // Screens use these for paper, text and hairlines; brand fills (buttons, the
      // passport header) and the seal keep the brand tokens above.
      canvas: { DEFAULT: "var(--gt-canvas)", 2: "var(--gt-canvas-2)" },  // cotton, cotton.100
      surface: "var(--gt-surface)",                                       // white: cards, bars, menus
      wash: "var(--gt-wash)",                                             // ink.50
      sunken: "var(--gt-sunken)",                                         // ink.100
      track: "var(--gt-track)",                                           // ink.300
      fg: { DEFAULT: "var(--gt-fg)", 2: "var(--gt-fg-2)", 3: "var(--gt-fg-3)" },  // ink.900 / 800 / 700
      muted: "var(--gt-muted)",                                           // ink.600
      subtle: "var(--gt-subtle)",                                         // ink.500
      faint: "var(--gt-faint)",                                           // ink.400
      line: { soft: "var(--gt-line-soft)", DEFAULT: "var(--gt-line)", strong: "var(--gt-line-strong)", heavy: "var(--gt-line-heavy)" },  // ink.100 / 200 / 300 / 400
      heading: { DEFAULT: "var(--gt-heading)", 2: "var(--gt-heading-2)" }, // brand.900 / 800
      link: "var(--gt-link)",                                             // brand.700
      tint: { brand: "var(--gt-tint-brand)", "brand-2": "var(--gt-tint-brand-2)", alert: "var(--gt-tint-alert)", accent: "var(--gt-tint-accent)" },  // brand.50 / 100, alert.50, accent.50
      edge: { brand: "var(--gt-edge-brand)", alert: "var(--gt-edge-alert)", accent: "var(--gt-edge-accent)" },  // brand.200, alert.100, accent.100
      on: { alert: "var(--gt-on-alert)", "alert-2": "var(--gt-on-alert-2)", accent: "var(--gt-on-accent)" },  // alert.700 / 600, accent.700
      focus: "var(--gt-focus)",                                           // brand.500
    },
    fontFamily: {
      sans: ['"Noto Sans Bengali"', '"Noto Sans"', "system-ui", "-apple-system", '"Segoe UI"', "sans-serif"],
      mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      display: ["var(--font-display)"],
      ledger: ["var(--font-ledger)"],
    },
    extend: {
      // fluid sizes, desktop values 22 / 28 / 40 / 56 px (Tailwind's own xs..lg cover 12-18)
      fontSize: {
        h3: ["var(--text-h3)", { lineHeight: "1.3" }],
        h2: ["var(--text-h2)", { lineHeight: "1.2" }],
        h1: ["var(--text-h1)", { lineHeight: "1.1" }],
        display: ["var(--text-display)", { lineHeight: "1.05" }],
      },
      borderRadius: { card: "8px" },
    },
  },
};

export default config;
