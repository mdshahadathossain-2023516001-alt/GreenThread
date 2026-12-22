// Categorical slots in fixed order (tailwind.config.ts "series"). Colour follows
// the entity: energy sources have fixed slots; lines take slots by their sorted
// position, and anything past eight folds into "Other".
// Each colour is a CSS variable (app/globals.css), so charts follow light and dark
// mode with no re-render. Light: the series tokens. Dark: the same hues, with slots
// 4, 5 and 7 stepped for the dark card (validated with the dataviz palette checks:
// lightness band, CVD separation, >= 3:1 on #1c231e).
export const SERIES = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `var(--gt-series-${i})`);
export const SOURCE_SLOT: Record<string, number> = {
  grid_electricity: 0, natural_gas: 1, diesel: 2, solar: 3, lpg: 4, steam: 5,
};
export const OTHER = "var(--gt-chart-other)";    // light ink-400
export const GRID = "var(--gt-chart-grid)";      // light ink-100
export const AXIS = "var(--gt-chart-axis)";      // light ink-500
export const PEAK = "var(--gt-chart-peak)";      // light alert-500, the peak marker (status, labelled)
export const TARIFF = "var(--gt-chart-tariff)";  // accent-500, tariff peak hours
/** the 1 px gap between stacked segments: the card's own colour */
export const GAP = "var(--gt-surface)";

export function sourceColor(source: string): string {
  const i = SOURCE_SLOT[source];
  return i === undefined ? OTHER : SERIES[i];
}

export function colorsFor(keys: string[]): Record<string, string> {
  const sorted = [...keys].sort();
  return Object.fromEntries(sorted.map((k, i) => [k, i < SERIES.length ? SERIES[i] : OTHER]));
}
