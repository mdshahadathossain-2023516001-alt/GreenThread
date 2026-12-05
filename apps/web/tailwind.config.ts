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
    },
    fontFamily: {
      sans: ['"Noto Sans Bengali"', '"Noto Sans"', "system-ui", "-apple-system", '"Segoe UI"', "sans-serif"],
      mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
    },
  },
};

export default config;
