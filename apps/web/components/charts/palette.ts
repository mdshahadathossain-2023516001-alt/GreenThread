// Categorical slots in fixed order (tailwind.config.ts "series"). Colour follows
// the entity: energy sources have fixed slots; lines take slots by their sorted
// position, and anything past eight folds into "Other".
export const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"] as const;
export const SOURCE_SLOT: Record<string, number> = {
  grid_electricity: 0, natural_gas: 1, diesel: 2, solar: 3, lpg: 4, steam: 5,
};
export const OTHER = "#9aa39d";      // ink-400
export const GRID = "#eef0ee";       // ink-100
export const AXIS = "#6b756f";       // ink-500
export const PEAK = "#d93636";       // alert-500, the peak marker (status, labelled)

export function sourceColor(source: string): string {
  const i = SOURCE_SLOT[source];
  return i === undefined ? OTHER : SERIES[i];
}

export function colorsFor(keys: string[]): Record<string, string> {
  const sorted = [...keys].sort();
  return Object.fromEntries(sorted.map((k, i) => [k, i < SERIES.length ? SERIES[i] : OTHER]));
}
