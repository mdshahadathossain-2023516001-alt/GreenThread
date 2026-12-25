// Content settings for the public landing page (app/page.tsx).

/** The published passport behind "See a live passport" (DEMO_PASSPORT_SLUG);
 *  the button is hidden while none is set, and from anyone who is not signed in. */
export function demoPassportSlug(): string | null {
  return process.env.DEMO_PASSPORT_SLUG?.trim() || null;
}

/** Problem strip: figures from the GreenThread proposal, each with its source.
 *  Empty on purpose until the proposal's exact figures and links are supplied; the
 *  strip is hidden while it is empty. Each `label` is a key under landing:facts. */
export const FACTS: { value: string; label: string; sourceName: string; sourceUrl: string }[] = [];

/** Footer credits (proper names, shown as written); hidden while empty. */
export const TEAM = "";
export const CHALLENGE = "";
