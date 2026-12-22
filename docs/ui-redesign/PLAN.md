# GreenThread web redesign: build plan

21 Dec 2026. How [`docs/greenthread-frontend-plan.md`](../greenthread-frontend-plan.md)
will be built, based on the [audit](AUDIT.md). The design itself (The Measured
Thread: cotton and ink surfaces, provenance line styles, GSAP motion with one
hero moment per page) is as written in the design plan; this file covers order,
files, rules and open decisions.

## Ground rules

- **Scope.** Only `apps/web`. No change to any API call, data shape, auth rule, RLS policy or route path. A visual change that needs a logic change waits for Riyad's OK.
- **Tokens.**
  - The `brand`, `accent`, `alert`, `ink` and `series` tokens stay exactly as they are; new tokens are only added.
  - New tokens: `cotton`, font families, the type scale, radius and motion durations as CSS variables.
- **Motion.**
  - `gsap` and `@gsap/react`, with the `useGSAP` hook in `"use client"` components only.
  - Plugins are registered once in `lib/motion/gsap.ts`.
  - With `prefers-reduced-motion`, every movement becomes a short fade.
- **Strings.** Every new string goes through i18next, in `locales/en` and `locales/bn`. `test/i18n.test.ts` enforces this.
- **After every phase:**
  1. In `apps/web`, run `npm run build`, `npm run typecheck` and `npm test`, and fix every error.
  2. Commit, and push to `claude/adoring-dirac-4nhxrd`.
  3. Summarise, with screenshots of the changed pages at 375 px and 1280 px, in English and Bangla.
- **Before every phase:** list the files to create or change.

## Phases

| Phase | Work | Target | Main files |
| --- | --- | --- | --- |
| 0 | Audit and this plan | 21 Dec | `docs/ui-redesign/AUDIT.md`, `PLAN.md` |
| 1 | Tokens, fonts, cotton surface, provenance styles, GSAP setup, motion layer | 21 Dec | `tailwind.config.ts` (additions only), `app/globals.css`, `app/layout.tsx` (`next/font`: Fraunces, Noto Sans, Noto Sans Bengali, Noto Serif Bengali, JetBrains Mono), `package.json`; new `lib/motion/gsap.ts`, `lib/motion/tokens.ts`, `lib/motion/hooks.ts` (`useReveal`, `useStaggerList`, `useFlipList`, `useDrawLine`), `components/motion/Reveal.tsx`, `ThreadLine.tsx`, `AnimatedNumber.tsx`, `lib/provenance.ts` (line and badge style per source type) |
| 2 | Components: refactor the six, add the new ones | 22 Dec | `components/ui/*` refactor; new Input, Select, Tabs, Dialog, Toast, Skeleton, Stepper, ProvenanceBadge, LedgerLabel; strings in `locales/*/common.json` |
| 3 | Public passport (mobile first, under 200 KB JS) | 22 Dec | `app/p/[slug]/page.tsx`, passport CSS moved onto tokens, `locales/*/passport.json` |
| 4 | Landing: hero thread scene and pinned how-it-works | 23 Dec | `app/page.tsx`, new `components/landing/*` (hero loaded with `next/dynamic`), a new `landing` namespace in `lib/i18n/config.ts` and `locales/*` |
| 5 | App shell, dashboard, order detail publish moment | 24 Dec | `app/app/layout.tsx`, `app/app/f/[fid]/layout.tsx`, new `app/app/f/[fid]/template.tsx`, `components/app/FactoryNav.tsx` (left rail, bottom bar on phones), dashboard page, `orders/[oid]/page.tsx`, `PassportReview.tsx`, chart line draw-in |
| Verify | Bangla, phone and desktop widths, reduced motion, Lighthouse, demo path | 24 Dec | checklist in the design plan; 25 Dec is the rehearsal |
| 6 | Scheduler Flip, uploads, assistant, orders, settings, audit, knowledge | after the final | page files under `app/app/f/[fid]/` |
| 7 | Dark mode and polish | after the final | tokens for `ink.900` surfaces |

Loading states also move from text to `Skeleton`, and `window.confirm` to
`Dialog`, in the phase that touches each screen (2 for the parts, 5 and 6 for
the screens). Both keep the same calls.

## Screenshots

- Run `next dev` in `apps/web` against the hosted GreenThread Supabase project, using its publishable key.
- Playwright signs in as the seeded demo users (`admin@`, `energy@`, `merch@demo.greenthread.test`) and captures each changed page at 375 and 1280 px, with the language set to `en` and then `bn`.
- The public passport needs a published passport (open question 6).

## Open questions

Each is asked before the phase it affects. Nothing here blocks Phase 1 or 2.

| # | Phase | Question | Default if no answer |
| --- | --- | --- | --- |
| 1 | 3 | The public passport currently follows the phone's dark mode. The design is light first, with dark mode in phase 7. Drop the automatic dark mode until then? | keep light only, as the design plan says |
| 2 | 4 | "See a live passport" needs a published passport slug. Publish one demo passport on the hosted project (a write there), and put its slug in an env var? | button hidden until a slug is set |
| 3 | 4 | Problem strip: the three figures from the proposal (RMG share of national emissions, 3% of factories on renewables, Bangladesh's share of EU apparel imports) with their source links. Please send the exact numbers and links. | strip left out |
| 4 | 5 | Factory picker: tariff class, this month's kg CO2e and a data-quality bar need new reads. Add them? | name, city and role only, restyled |
| 5 | 5 | Dashboard tiles: the design wants BDT and share measured; today the tiles are t CO2e, kWh, intensity and open fixes. Compute the new two (new data), or keep the current four? | keep the current four, restyled |
| 6 | 5 | Accept and reject buttons on dashboard fixes: a new write call to the existing `PATCH /recommendations/{id}`. Add them? | read-only list |
| 7 | 5 | Date range in the top bar would need state shared across pages. Keep it on the dashboard? | keep it on the dashboard |
| 8 | 6 | Orders table: buyer, kg CO2e per piece and passport status are not in the `/orders` response. | current columns, restyled |
| 9 | 6 | Uploads bill review and a Settings members tab are new screens over existing APIs. In scope? | out of scope |
| 10 | all | The design plan asks for two or three screenshots of sites you like as references. | design from the plan text alone |
