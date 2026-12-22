# GreenThread Frontend Design Plan

Dec 21, 2026 · @Riyad

This plan redesigns the GreenThread web app’s look, motion and screens without changing its backend, and is written for Claude Code to run after the backend plans.

## Context

**Reminder for Claude Code:** the backend plans (base, add-on, plan 3, the BERC tariff fix, Gemini and the closing tasks) are already built in this repo. This plan only changes how `apps/web` looks and moves. Do not change API calls, data shapes, auth, row-level security or route paths.

### What the web app has today

| Area | Current state |
| --- | --- |
| Framework | Next.js 16 (App Router), React 19, TypeScript |
| Styling | Tailwind CSS 4 with brand tokens in `tailwind.config.ts`: deep green `brand`, saffron `accent`, red `alert`, `ink` neutrals, 8 colour-blind-checked chart `series` colours |
| Charts | Recharts 3, five charts in `components/charts/` |
| Language | i18next with Bangla and English, Noto Sans Bengali font |
| UI parts | Badge, Button, Card, DataTable, EmptyState, StatTile in `components/ui/` |
| Animation | None |

### Pages

| Route | Who uses it |
| --- | --- |
| `/` | Public landing page |
| `/login` | Everyone |
| `/app` | Factory picker |
| `/app/f/[fid]` | Dashboard: energy, emissions, recommendations |
| `/app/f/[fid]/uploads` | Energy manager: bills and CSV |
| `/app/f/[fid]/scheduler` | Energy manager: peak-load plan |
| `/app/f/[fid]/orders` and `/orders/[oid]` | Merchandiser and compliance officer: orders and passports |
| `/app/f/[fid]/assistant` | Compliance assistant chat |
| `/app/f/[fid]/knowledge` | Admin: document library |
| `/app/f/[fid]/audit` | Audit log and AI tool calls |
| `/app/f/[fid]/settings` | Tariff, flexible loads, members |
| `/p/[slug]` | Public passport page that buyers reach from the QR code |

### Deadline

The Congress Day final is on 26 December 2026. The build order at the end puts the three screens judges will see first (landing, dashboard, public passport) ahead of everything else.

## Design direction: “The Measured Thread”

GreenThread follows energy from a factory meter, through the production line, into one garment’s passport, so the interface is drawn like a textile and every animation traces a thread. This is the same approach as the ProjectBridge “Load-Bearing Motion” redesign: one visual metaphor taken from the product, motion that always means something, and one hero moment per page.

### Visual language

- **Woven grid:** a quiet 12-column grid shown as faint warp (vertical) and weft (horizontal) hairlines on the landing page and passport page, hidden inside the app.
- **Thread lines:** 1.5 px lines with rounded ends connect related things: a meter to a line, a line to an order, an order to its passport. They are the only decorative element.
- **Stitch marks:** a dashed “running stitch” line marks anything estimated or not yet approved; a solid line marks measured or approved data. The provenance rule becomes visible.
- **Ledger labels:** small monospace annotations beside content, such as `LINE 03 / SEWING`, `kWh 1,842`, `SHA-256 4f2a…`, to give the precision of an audit document.
- **Two surfaces:** deep green “ink” for the landing hero and public passport, warm off-white “cotton” paper for app screens. Saffron appears only where something is verified, saved or highlighted.

### What to avoid

Glassmorphism, gradient blobs, stock factory photos, emoji icons, leaf-and-globe “eco” clichés, and animation that only decorates. GreenThread should look like a precise compliance tool with its own identity, at the craft level of Linear or Stripe.

### Visual references

Give Claude Code two or three screenshots of sites you like before it starts. It designs far better against a picture than against adjectives.

## Design system

Keep the existing brand tokens in `tailwind.config.ts` (they already block off-brand colours) and add a thin layer of CSS variables on top for surfaces, provenance, type and motion.

### Colour roles

| Role | Token | Use |
| --- | --- | --- |
| Ink surface | `brand.900` #072a19 | Landing hero, public passport header, footer |
| Cotton surface | new `cotton` #fbf9f4 | App page background |
| Card | `white` with `ink.200` hairline | Cards, tables, panels |
| Primary | `brand.500` / `brand.600` | Main buttons, links, headings |
| Verified / selected | `accent.500` saffron | Approved passports, the verified seal, the selected item; nothing else |
| Error / destructive | `alert.500` | Errors, rejections, delete |
| Charts | `series.1`–`series.8` | Unchanged, in fixed order |

### Provenance styles (the core visual rule)

| source\_type | Line style | Badge |
| --- | --- | --- |
| measured | Solid `brand.500` | Solid green “Measured” |
| bill | Solid `ink.600` | Grey “From bill” |
| estimated | Dashed `ink.400` (running stitch) | Outlined “AI-estimated · 87%” with its confidence |
| simulated | Dotted `ink.300` | Outlined “Simulated (demo)” |

The same style appears in badges, chart lines and thread lines, so a judge can tell measured from estimated at a glance anywhere in the app.

### Type

| Role | English | Bangla | Use |
| --- | --- | --- | --- |
| Display | Fraunces | Noto Serif Bengali | Landing and passport headlines only |
| UI text | Noto Sans | Noto Sans Bengali (already used) | Everything else |
| Ledger | JetBrains Mono | Noto Sans Bengali fallback | Annotations, IDs, hashes, figures in tables |

Load all fonts with `next/font/google`, subset to the scripts used. Use a fluid type scale with `clamp()`: 12, 14, 16, 18, 22, 28, 40, 56 px at desktop. Figures in tables use tabular numbers.

### Spacing, shape and depth

- 4 px base spacing (4, 8, 12, 16, 24, 32, 48, 64, 96).
- Radius 8 px for cards and inputs, 999 px for badges only.
- Depth from hairlines and a 2–3% paper grain on cotton surfaces, not heavy shadows.

### Components

- **Refactor onto the tokens:** Button, Badge, Card, DataTable, EmptyState, StatTile.
- **Add:** Input, Select, Tabs, Dialog, Toast, Skeleton, Stepper (for passport status), ProvenanceBadge, ThreadLine (SVG), LedgerLabel, AnimatedNumber.
- **Every component has** hover, focus-visible, active, disabled and loading states.

### Dark mode

Light mode first. Dark mode only after the final, using `ink.900` surfaces designed separately, not an inverted light theme.

## Motion with GSAP

Every animation traces a thread: energy flowing from a source to where it is counted, or a record settling into a verified state. Nothing moves only to decorate.

### Rules

1. **Lines draw before content arrives:** a thread line draws in (DrawSVG), then the content it points to fades and settles onto it.
2. **Weighted easing:** `power3.out` for entrances, `expo.inOut` for section and page changes, `back.out(1.4)` only for the passport “verified” seal. No linear or bouncy defaults.
3. **Durations:** 0.15–0.3 s for hover and press, 0.5–0.8 s for entrances, at most 1.4 s for a hero sequence. The interface is always usable before an animation ends.
4. **One hero moment per page.** Everything else stays quiet.
5. **Only `transform`, `opacity` and SVG stroke properties** are animated, so there is no layout shift.
6. **Reduced motion:** with `prefers-reduced-motion`, every movement becomes a short fade, and scroll pinning and smooth scrolling turn off.

### Signature moments

| Where | Moment | GSAP pieces |
| --- | --- | --- |
| Landing hero | “From meter to garment”: a thread draws from a meter icon, through three production lines, into a garment tag that becomes a QR passport; the headline splits in by line | DrawSVG, SplitText (screen-reader safe), timeline |
| Landing “How it works” | Pinned scroll through Monitor → Optimize → Trace → Report; each step redraws part of the same thread diagram | ScrollTrigger (pin, scrub) |
| Dashboard | Stat tiles count up to their values once; chart lines draw in left to right | Custom `AnimatedNumber`, Recharts animation timed to tokens |
| Scheduler | Accepting a plan slides the movable job blocks out of the 17:00–23:00 peak band, and the peak line drops | Flip |
| Order detail | Publishing a passport: the dashed estimated threads turn solid where approved, then a saffron seal stamps on with the hash | timeline, `back.out(1.4)` |
| Public passport | The verified badge draws its check mark; the provenance bar fills by source type | DrawSVG, stagger |
| Lists and tables | New rows fade in with a short stagger; filtering and sorting move rows smoothly | stagger, Flip |

### Technical rules

- Install `gsap` and `@gsap/react`. All GSAP plugins are free since 2025; register DrawSVG, SplitText, ScrollTrigger and Flip once in `lib/motion/gsap.ts`, a client-only module.
- Use the `useGSAP` hook in `"use client"` components only, so cleanup works under React 19 StrictMode and on route changes.
- Call `ScrollTrigger.refresh()` after async data and fonts load, and kill triggers on route change.
- Build a small motion layer instead of one-off code: `lib/motion/tokens.ts` (durations, eases, staggers), hooks `useReveal`, `useStaggerList`, `useFlipList`, `useDrawLine`, and components `<Reveal>`, `<ThreadLine>`, `<AnimatedNumber>`.
- Use the App Router `template.tsx` for page-enter animations; do not fake exit transitions.
- Smooth scrolling (Lenis or ScrollSmoother) only on the landing page, never inside the app, chat or forms.
- Load the landing hero scene with `next/dynamic` so the app pages stay light.

## Screens

The landing page, dashboard and public passport are what judges see first, so they get the most design work; the other screens share one app shell and the same components.

### Landing page (`/`)

1. **Hero (ink surface):** headline “Every garment, its true carbon footprint”, one line on the problem, two buttons (“See a live passport” opening a demo `/p/...`, “Sign in”), and the meter-to-garment thread animation on the right.
2. **Problem strip:** three figures from the proposal as ledger cards: RMG share of national emissions, 3% of factories on renewables, Bangladesh’s share of EU apparel imports. Each figure has its source link underneath.
3. **How it works:** the pinned Monitor → Optimize → Trace → Report sequence.
4. **Trust section:** the provenance styles (measured, from bill, AI-estimated) with a one-line explanation each, plus “human approval before every passport”.
5. **Footer:** team name, the challenge name, the language switcher.

### App shell (all `/app` pages)

- Left rail with the factory name, role and navigation; collapses to a bottom bar on phones.
- Top bar with date range, language switcher and the user menu.
- Cotton background, white cards, ledger labels on section headings.

### App screens

| Screen | Layout | Key elements |
| --- | --- | --- |
| Factory picker (`/app`) | Card per factory | Name, tariff class, this month’s kg CO2e, data-quality bar |
| Dashboard | 4 stat tiles, then 2 charts, then recommendations | kWh, kg CO2e, BDT, share measured; energy over time by line; forecast vs actual; ranked fixes with BDT and CO2e saving and an accept or reject button |
| Uploads | Drop zone, then a review queue table | Bill preview beside the extracted fields; confidence and issues as badges; approve and reject; CSV column mapping as a stepper |
| Scheduler | Before and after chart on top, job list below | Peak band shaded 17:00–23:00; kW reduction and BDT saving shown separately; accept or reject |
| Orders | Table with status chips | Order, buyer, pieces, kg CO2e per piece, passport status |
| Order detail | Left: allocation (lines and periods); right: passport preview | Stepper draft → in review → approved → published; plausibility flags the officer must clear; provenance on every value; Bangla and English passport text |
| Assistant | Chat on the left, sources panel on the right | Each answer’s citations open the document passage; “not found” shown as a clear empty state, not an error |
| Knowledge | Document list | Title, source, year, topics, chunk count; upload for admins |
| Audit | Two tabs | Audit log and AI tool calls, filterable by user and action |
| Settings | Tabs | Tariff class and sanctioned load, flexible loads, members and roles |

### Public passport (`/p/[slug]`)

A buyer opens this from a QR code on a phone, so it is designed mobile first.

1. **Header (ink):** order, product, factory, period, and the verified seal (saffron) or a clear “not verified” state.
2. **Headline figure:** kg CO2e per garment, large, with total kg CO2e beneath.
3. **Provenance bar:** one bar split into measured, from bill, AI-estimated and simulated shares.
4. **Breakdown:** energy by source and by production line, each value with its provenance badge.
5. **Verification:** hash, signer key ID, published date, “Download JSON” and a short “How to verify” note.
6. **Superseded banner** when a newer version exists.

## Bangla, accessibility and performance

These rules apply to every screen and are checked in the last phase.

### Bangla

- Every new string goes through i18next, in both `locales/en` and `locales/bn`; no hardcoded text in components.
- Bangla text runs 15–25% wider than English, so buttons, tabs and stat tiles must not have fixed widths; test every screen in Bangla.
- SplitText splits Bangla by line or word, never by character, so conjuncts stay intact.
- In Bangla mode, numbers and dates use `Intl` with `bn-BD`, except hashes, IDs and ledger codes, which stay in Latin digits.
- Bangla line height is at least 1.6 for body text.

### Accessibility

- WCAG 2.1 AA contrast, including saffron on white (use `accent.700` for saffron text).
- Provenance is never shown by colour alone: every style also has a text label and a line pattern.
- Visible focus rings, full keyboard use, focus trapped in dialogs, `aria-live` for toasts and the assistant’s answers.
- Charts have a text summary and a “show data” table for screen readers.
- SplitText headlines keep the original sentence readable to screen readers.

### Performance

- Lighthouse on the landing page and public passport: Performance 90 or above on mobile, Accessibility 95 or above.
- No layout shift from fonts or animations: reserve space and use `next/font`.
- Animations hold 60 fps on a mid-range Android phone; the landing hero scene loads after first paint.
- The public passport works on a slow 3G connection: under 200 KB of JavaScript, no animation needed to read it.

## Build order, checklist and prompt

With the final on 26 December, phases 0–5 must be done by 24 December so 25 December is free for a full demo rehearsal; phases 6–7 are done only if time allows.

| Phase | Work | Target date |
| --- | --- | --- |
| 0 | Audit: list every page, component and state; write `docs/ui-redesign/AUDIT.md` and `PLAN.md`; stop for approval | 21 Dec |
| 1 | Tokens, fonts, cotton surface, provenance styles, GSAP setup and the motion layer | 21 Dec |
| 2 | Components: refactor the six existing, add the new ones | 22 Dec |
| 3 | Public passport page | 22 Dec |
| 4 | Landing page with the hero and the pinned how-it-works | 23 Dec |
| 5 | App shell, dashboard, order detail with the publish moment | 24 Dec |
| 6 | Scheduler Flip, uploads review, assistant, orders, settings, audit, knowledge | After the final if needed |
| 7 | Dark mode and polish | After the final |
| Verify | Bangla, phone and desktop widths, reduced motion, Lighthouse, full demo path | 24 Dec, then 25 Dec rehearsal |

### Checklist

- [ ] `npm run build`, `npm run typecheck` and all tests pass after every phase.
- [ ] No API call, data shape, auth rule or route path changed.
- [ ] Every screen works in Bangla and English with no overflowing text.
- [ ] Measured, from bill, AI-estimated and simulated values look different everywhere, with text labels.
- [ ] Reduced motion turns every movement into a fade.
- [ ] Fast route switching leaves no ScrollTrigger running.
- [ ] Lighthouse targets met on the landing page and public passport.
- [ ] The full demo path works: upload a bill, see the dashboard, accept a schedule, publish a passport, open it from the QR code on a phone.

### Prompt to give Claude Code

Export this doc as Markdown, save it as `docs/greenthread-frontend-plan.md`, start Claude Code in plan mode (Shift+Tab), then paste:

```text
The GreenThread backend plans are already built in this repo. Do not change
any API call, data shape, auth rule, RLS policy or route path. This task only
redesigns apps/web.

Read docs/greenthread-frontend-plan.md and follow it.

Start with Phase 0 (audit only, no code changes): list every route, component,
loading/empty/error state and every place dynamic data appears, and write
docs/ui-redesign/AUDIT.md and docs/ui-redesign/PLAN.md. Stop and show me the
plan before Phase 1.

Then work phase by phase in the order and dates in the plan. Before each phase,
list the files you will create or change. After each phase, run npm run build,
npm run typecheck and the tests, fix every error, commit with a clear message,
and give me a short summary with screenshots of the changed pages at 375 px
and 1280 px, in English and in Bangla.

Use gsap and @gsap/react with the useGSAP hook in client components only.
Keep the existing Tailwind brand tokens; add new tokens, never replace them.
Every new string goes through i18next in both en and bn.
If a visual change needs a logic change, ask me first.
```

Attach two or three screenshots of sites you like when you paste the prompt.
