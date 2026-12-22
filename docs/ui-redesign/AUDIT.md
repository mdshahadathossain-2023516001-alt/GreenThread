# GreenThread web: UI audit (Phase 0)

21 Dec 2026. A read-only audit of `apps/web` before the redesign in
[`docs/greenthread-frontend-plan.md`](../greenthread-frontend-plan.md). No code
was changed for it.

**Untouchable:** everything under `app/api/`, `lib/` data and auth helpers
(`api-client.ts`, `supabase*.ts`, `http.ts`, `route.ts`, `core.ts`,
`passports.ts`, `public-passport.ts`, `report.ts`), `proxy.ts`, and every route
path. The redesign changes markup, styles, i18n strings and client-side motion only.

## 1. Routes

### Pages (13)

| Route | File | Render | Data it reads or writes |
| --- | --- | --- | --- |
| `/` | `app/page.tsx` (14 lines) | server | none: title, body, a link to `/app` |
| `/login` | `app/login/page.tsx` | client | Supabase `auth.signInWithPassword`; `GET /api/v1/profile` (restores language) |
| `/app` | `app/app/page.tsx` | server | Supabase `factory_members` (factory_id, role, valid_until), `factories` (id, name, city, country); redirects when there is one factory |
| `/app` layout | `app/app/layout.tsx` | server, `force-dynamic` | `auth.getUser()`; redirects to `/login`; header with the logo, LanguageSwitcher, email and SignOut |
| `/app/f/[fid]` layout | `app/app/f/[fid]/layout.tsx` | server | `factories` (id, name, timezone), `factory_members` (role, extra_roles, valid_until) → `FactoryProvider`; factory name as h1 and `FactoryNav` |
| `/app/f/[fid]` | `.../page.tsx` (dashboard) | client | `GET emissions?from&to&group=line,source,day`, `GET forecasts` (not for merchandisers), `GET recommendations?status=open&limit=5` |
| `/app/f/[fid]/orders` | `.../orders/page.tsx` | client | `GET orders?limit=100` (roles with orders access only) |
| `/app/f/[fid]/orders/[oid]` | `.../orders/[oid]/page.tsx` | client | `GET orders/{id}/footprint`; PassportReview: `GET orders/{id}/passports`, `POST passports/{id}/submit`, `POST passports/{id}/review`, `POST orders/{id}/passports/{v}/publish`; PassportText: `GET/POST passports/{id}/text`; links to `report.pdf`, `report.json`, `/p/{slug}` |
| `/app/f/[fid]/uploads` | `.../uploads/page.tsx` | client | `GET meters`, `POST uploads/preview`, `POST uploads/csv`, `POST uploads/production` |
| `/app/f/[fid]/scheduler` | `.../scheduler/page.tsx` | client | `GET schedules?date=`, `POST schedules`, `PATCH schedules/{id}` (accept or reject) |
| `/app/f/[fid]/assistant` | `.../assistant/page.tsx` | client | `GET assistant/threads`, `GET assistant/threads/{id}`, `POST assistant/ask` |
| `/app/f/[fid]/knowledge` | `.../knowledge/page.tsx` | client | `GET kb/documents`, `POST kb/documents` (upload), `DELETE kb/documents/{id}` |
| `/app/f/[fid]/audit` | `.../audit/page.tsx` | client | `GET audit?kind&before` (paged with a cursor) |
| `/app/f/[fid]/settings` | `.../settings/page.tsx` | client | `GET/POST tariffs`, `GET tariff-templates`, `GET/POST flexible-loads`, `PATCH/DELETE flexible-loads/{id}`; AiUsage: `GET ai-usage` |
| `/p/[slug]` | `app/p/[slug]/page.tsx` | server, ISR 60 s, `noindex` | `getPublicPassport`, `checkPassport` (hash and signature on every render), `getPublicPassportText`; `?lang=bn` switches language |
| not found | `app/not-found.tsx` | server | none |

### Non-page routes (do not touch)

- 41 handlers under `app/api/v1/**/route.ts`.
- `app/p/[slug]/payload.json/route.ts`.
- `app/well-known/greenthread-key/route.ts`, rewritten from `/.well-known/greenthread-key`.

### Missing route files

There is no `loading.tsx`, `error.tsx` or `template.tsx` anywhere. Navigation
shows nothing until the client page mounts, and an uncaught render error shows
Next's default error screen.

## 2. Components

| Group | Component | Notes for the redesign |
| --- | --- | --- |
| `ui/` | `Badge` | tones neutral, good, warn, alert; each shows an icon glyph (• ✓ ! ✕) plus a word. Becomes the base of ProvenanceBadge. |
| | `Button` | primary, secondary, danger, ghost; `min-h-10`; focus ring `accent-500`. No loading state. |
| | `Card` | `rounded-xl`, `shadow-sm`; optional title and actions header |
| | `DataTable` | scrolls sideways inside its card; `numeric` columns are right-aligned and tabular; `empty` slot |
| | `EmptyState` | dashed box with a title, optional body and action |
| | `StatTile` | label, value, unit, hint, tone; value is a pre-formatted string |
| `app/` | `FactoryNav` | horizontal scrolling tabs, role-filtered (orders, uploads, audit); active tab has a saffron underline |
| | `FactoryContext` | role helpers (`canEnergy`, `canOrders`, `canSubmit`, `isCompliance`, `canAudit`, `isAdmin`); logic, keep as is |
| | `LanguageSwitcher` | EN / বাংলা; saves to the profile (`PUT /api/v1/profile`) or only sets a cookie on public pages |
| | `RangePicker` | 7, 30 or 90 days; dashboard only |
| | `SignOut` | Supabase sign-out, then `/login` |
| | `Status` | `Loading` (text, `role=status`) and `LoadError` (alert with a retry button) |
| | `PassportReview` | status badge, plausibility flags with clear notes, submit, approve or reject with a comment, publish; embeds `PassportText` |
| | `PassportText` | AI summary in Bangla and English: write, verified or rejected states |
| | `AiUsage` | AI spend this month by task (settings) |
| `charts/` | `ChartFrame` | title, legend (solid, dashed or area swatch), **"show table" toggle already present**, optional note |
| | `EnergyOverTime`, `EnergyBySource`, `ForecastVsActual`, `OrderFootprint`, `ScheduleChart` | Recharts 3; **all set `isAnimationActive={false}`**; colours from `charts/palette.ts` (series tokens) |
| root | `I18nProvider` | i18next instance per locale; `useSuspense: false` |

## 3. Loading, empty and error states

| Screen | Loading | Empty | Error |
| --- | --- | --- | --- |
| Login | button text "signing in" | n/a | `role=alert` "failed" text |
| Factory picker | none (server) | dashed "no factories" box | none |
| Dashboard | tiles show "…"; `Loading` text for charts and fixes | `EmptyState` no data; "no recommendations" text | `LoadError` (emissions only; a forecast or recommendations error is silent) |
| Orders | `Loading` | `EmptyState` empty; `EmptyState` no access | `LoadError` |
| Order detail | `Loading` (whole page) | "summary only" note when the footprint is not detailed | `LoadError` (whole page); review actions show a `role=status` message |
| Uploads | button text "uploading" | `EmptyState` no access | `role=alert` box; per-row errors in a table |
| Scheduler | `Loading` | `EmptyState` no plan (text differs for viewers); "no tariff" note | `LoadError`; action errors `role=alert` |
| Assistant | pending message bubble; `aria-live` answer list | "no threads"; `not_found` answers get a warn badge | `role=alert` |
| Knowledge | `Loading` | `EmptyState` (admin and viewer texts) | `LoadError`; `role=status` message |
| Audit | `Loading` | `EmptyState` | `LoadError` |
| Settings | `Loading` (tariff, loads) | "no template", "no templates yet", `EmptyState` no loads | `LoadError`; `role=status` message |
| AI usage | `Loading` | `EmptyState` | `LoadError` |
| Public passport | none (server, ISR) | `notFound()` | "not verified" badge and a do-not-rely line; superseded banner |

Destructive confirms use `window.confirm` (delete a knowledge document, delete a
flexible load). The plan's Dialog component can replace those without changing
the calls.

## 4. Where dynamic data appears

These are the targets for `AnimatedNumber`, `ProvenanceBadge`, `LedgerLabel` and `Stepper`.

| Screen | Figures and fields |
| --- | --- |
| Factory picker | factory name, city, country, role |
| Factory layout | factory name |
| Dashboard | t CO2e, kWh (compact), kg CO2e per kWh, open fixes count; energy over time by line (kWh or kg); energy by source; forecast vs actual with an 80% band; fixes: rank, title, BDT per year, kg CO2e saving |
| Orders | PO number, product, pieces, start and end date |
| Order detail | PO, product, passport status and version; kg CO2e per piece, total, pieces, data-quality score; source shares (measured, bill, estimated, simulated); footprint by group and source; review: flags (rule, severity, message, clear note), comments, dates; summary text in Bangla and English |
| Uploads | meters (name, unit); preview columns and rows, row count, kind; result: accepted, duplicates, rejected, per-row errors |
| Scheduler | peak kW before and after, actual peak, cost BDT before and after (saving), kg CO2e after; status, solver status, reason; before and after load profile; jobs: name, power, usual start, new start and end, moved |
| Assistant | threads (title, updated); messages, citations (title, source, year, page, section, excerpt, URL), tool calls (tool, args), not-found flag |
| Knowledge | title, type, language, topics, year, version, chunk count, status, shared, uploaded at, source URL |
| Audit | time, kind (audit or MCP), actor, action, entity, status, duration |
| Settings | tariff template (class, rates, peak window, demand charge, source), current tariff and valid-from date; loads (name, power, duration, usual start, earliest start, deadline, can split, active); AI usage by task |
| Public passport | product, PO, factory, city, country, MIB id, version; kg per piece, total, pieces, data quality; per-figure provenance (source type, confidence, source ref, factor); source shares; warnings; energy by source; emission factors; period; SHA-256 published and recomputed, key id, signature, published date; superseded banner |

## 5. Foundations

- **Tokens.**
  - `tailwind.config.ts` *replaces* Tailwind's palette with `brand`, `accent`, `alert`, `ink` and `series` (1–8), on purpose, so off-brand colours cannot creep in.
  - It defines no spacing, type, radius or motion tokens.
  - Tailwind v4 reads it through `@config "../tailwind.config.ts"` in `globals.css`.
- **Fonts.**
  - No font is loaded (no `next/font`, no `@font-face`).
  - The Tailwind `sans` stack names Noto Sans Bengali, but `globals.css` sets `body { font: … system-ui }`. So both Bangla and English render in whatever the device has.
- **Two styling systems.** App screens use Tailwind classes. The landing page, not-found and public passport use plain CSS classes (`.wrap`, `.badge`, `.stats`, `.shares`…) in `globals.css`, with their own `:root` variables.
- **Dark mode.** The public passport already switches to dark automatically with `prefers-color-scheme: dark`. App screens are light only.
- **Assets.** There is no `public/` folder: no favicon, images or icons.
- **Motion.** None. No gsap installed, and Recharts animation is off in every chart.
- **Surfaces.** The app background is `ink-50` and cards are white with `shadow-sm`. The header is sticky, `bg-white/95 backdrop-blur`.
- **i18n.**
  - 11 namespaces (`lib/i18n/config.ts`), with matching `locales/en` and `locales/bn` JSON.
  - `test/i18n.test.ts` fails if any `t()` key is missing from a locale or the locales differ, so every new string must land in both.
  - Numbers and dates go through `lib/format.ts` (`bn-BD` digits in Bangla).
- **Hardcoded English.**
  - `/p/[slug]` metadata title `Carbon passport {slug}`.
  - Root metadata `description`.
  - The literal `MIB` prefix on the passport.
  - The `https://` placeholder in knowledge.
  - Everything else goes through `t()`.
- **Fixed sizes that may clip Bangla or phones.**
  - Assistant panes `h-[60vh]`, `h-[80vh]`, `h-80`.
  - Message bubbles `max-w-[85%]`.
  - `min-w-64` comment box in PassportReview.
  - Chart height `h-64`/`h-72`.
  - No fixed-width buttons, tabs or tiles.
- **Accessibility already in place.**
  - Badges carry words, not colour alone.
  - Charts have a table view.
  - Tables have captions.
  - Buttons have a focus ring.
  - `aria-pressed` on toggles, `aria-current` on nav.
  - `role=alert` and `role=status` messages.

## 6. Design plan vs what the data supports

The design plan names a few elements that today's API responses or screens do
not provide. Adding them would change logic or data calls, so each waits for a
decision (see PLAN.md, "Open questions").

| Design plan asks for | Today |
| --- | --- |
| Factory picker: tariff class, this month's kg CO2e, data-quality bar | picker reads name, city, country only |
| Dashboard tiles: kWh, kg CO2e, **BDT**, **share measured** | tiles are t CO2e, kWh, intensity (kg/kWh), open fixes; no BDT total or measured share is fetched |
| Dashboard fixes with accept or reject buttons | read-only list (`PATCH /recommendations/{id}` exists but no UI calls it) |
| Orders table: buyer, kg CO2e per piece, passport status | `/orders` returns order rows only (PO, product, pieces, dates) |
| Uploads: bill preview beside extracted fields, review queue | Uploads handles CSV readings and production only; the bills API exists but has no screen |
| Settings: members and roles tab | no members UI (the `members` API exists) |
| Top bar date range for the whole app | the range is dashboard state only |
| Landing "See a live passport" | needs a published passport slug; the hosted project has none |
