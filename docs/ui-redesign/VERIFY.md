# GreenThread web redesign: verification (24 Dec 2026)

Verification of phases 0–5 against the checklist in
[`docs/greenthread-frontend-plan.md`](../greenthread-frontend-plan.md).

- **Setup:** production build (`next start`) against the hosted Supabase project, signed in as `admin@demo.greenthread.test`.
- **Tools:** Playwright (the preinstalled Chromium) and Lighthouse 13.9.1.
- **Nothing was written to the hosted project** during these checks.

## Checklist

| Plan checklist item | Result | Evidence |
| --- | --- | --- |
| `npm run build`, `npm run typecheck` and all tests pass after every phase | **Pass** | Every phase commit; final run below: web 21 tests, packages 6, both typechecks clean. |
| No API call, data shape, auth rule or route path changed | **Pass** | See "Backend unchanged" below. |
| Every screen works in Bangla and English with no overflowing text | **Pass** | See "Screen sweep" below. |
| Measured, from bill, estimated and simulated look different everywhere, with text labels | **Pass** | One source of truth (`lib/provenance.ts`, tested). Used by the passport (tags, source bar, line table), landing trust section, order detail, factory picker and dashboard tile. Each has its own line pattern (solid, solid grey, dashed stitch, dotted) and a text label. |
| Reduced motion turns every movement into a fade | **Pass** | See "Reduced motion" below. |
| Fast route switching leaves no ScrollTrigger running | **Pass** | See "Route switching" below. |
| Lighthouse targets met on the landing page and public passport | **Pass** | See "Lighthouse" below. |
| Full demo path: upload a bill, see the dashboard, accept a schedule, publish a passport, open it from the QR code on a phone | **Partly verified here** | Dashboard ✓, publish (v1 published and verified, plus the publish moment on a preview) ✓, QR ✓. **Bill reading and schedules** need the Python core service, which isn't reachable from this environment; they go to the 25 Dec rehearsal below. The bill-upload and allocation screens were missing and have since been built (see "Added after verification"). |

### Backend unchanged

`git diff a48dec9..HEAD` (from before phase 1):
- No changes under `apps/web/app/api/`, `supabase/` or `packages/`.
- No changes to the data and auth helpers in `apps/web/lib/`.
- No `route.ts` file changed, and no page was added, moved or removed. Page files changed only in how they render; every call keeps its endpoint, method and body (re-checked after phase 6).
- The only files added under `app/` are `login/layout.tsx`, `f/[fid]/template.tsx` and `icon.svg`. None changes an existing path.

### Screen sweep

The sweep loaded 14 pages:
- landing, login, public passport (en and `?lang=bn`), 404;
- factory picker;
- dashboard, orders, order detail, uploads, scheduler, assistant, knowledge, audit, settings.

Each at 375 and 1280 px, in en and bn: 56 page views. It looked for four problems:
- console or page errors;
- page-level horizontal overflow;
- visible text clipped by its box or running past the viewport (tables that scroll inside their card are allowed);
- raw translation keys shown as text.

Result: **0 findings**. To rule out a broken test, each of the four detectors was run against a page built to fail, and each caught its case.

### Reduced motion

The same 56 page views under `prefers-reduced-motion: reduce`:
- no pinning;
- no element mid-movement 150 ms after load.

On the landing page, 500 ms after load, 68 elements are mid-animation with full motion and **0** with reduced motion.

### Route switching

Five rounds of: landing (scrolled into the pinned "How it works") → Sign in → back → the live passport → back.
- **On landing:** exactly 1 pin every time.
- **On other pages:** 0 pins, with normal page heights (login 900 px, passport 2177 px).
- **After five rounds:** the landing page is the same height as on the first visit (4988 px).
- **Errors:** none in the console.

### Lighthouse

Lighthouse 13.9.1, default throttling.

| Page | Device | Performance | Accessibility | Best practices | SEO |
| --- | --- | --- | --- | --- | --- |
| `/` (landing) | mobile | **96** (target ≥ 90) | **100** (target ≥ 95) | 100 | 100 |
| `/` (landing) | desktop | 100 | 100 | 96 → 100 after the favicon fix | 100 |
| `/p/{slug}` (passport) | mobile | **99** | **100** | 100 | 60* |
| `/p/{slug}` (passport) | desktop | 100 | 100 | 96 → 100 after the favicon fix | 60* |

\* SEO 60 comes only from `is-crawlable`: passports are deliberately `noindex`, so order data stays out of search engines.

The mobile runs measured:
- **Landing:** LCP 0.8 s, TBT 340 ms, CLS 0.
- **Passport:** LCP 0.6 s, TBT 130 ms, CLS 0.

The landing page's mobile Performance score was 93 on the first run and 96 on the re-run after the favicon fix.

**Passport on a slow connection:**
- **JavaScript:** 167.7 KB compressed across 9 files (budget 200 KB).
- **Without JavaScript:** the page is complete. The verified state, every figure, the line table and the hash are all in the server HTML.

### Demo path (the parts verified here)

1. **Sign in** → factory picker → **dashboard**: tiles, charts and fixes list. The measured share is 0 %, correctly, since the demo data is simulated.
2. **Order detail** for PO-2026-0001: published v1, the review trail with both cleared flags, the saffron seal and a link to the public page.
3. **Publish moment**: shown on a preview page, because v1 is already published. The thread into "published" turns solid, then the seal stamps on with the hash; under reduced motion it fades.
4. **QR**:
   - `report.pdf` downloaded as the admin, rendered to PNG and decoded.
   - It points to `/p/2u16M7IejZ1mEFXM`, which opens verified on a 375 px phone viewport in English and Bangla.
   - The QR's host comes from the web app's `PUBLIC_SITE_URL`.
5. **Uploads and scheduler**: both screens render with their forms and actions in both languages; nothing was submitted.

## Fixed during verification

- **Favicon:** browsers requested `/favicon.ico` on every page and got a 404 (the app never had an icon). It logged a console error and cost Best Practices points. Added `app/icon.svg`: a deep-green disc with a pale thread through it.

## Open items before the final

1. **Bill and allocation screens: built after verification** (see "Added after verification" below). Bill *extraction* still needs the core service.
2. **Core service steps** (bill extraction, building and accepting a schedule) need the Python core service running against the hosted project. They're not verified here; see the rehearsal checklist.
3. **Vercel** (`greenthread-demo`) has no environment variables yet. It needs:
   - `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`;
   - `PUBLIC_SITE_URL=https://greenthread-demo.vercel.app`, so the PDF QR and the passport's signed link point to the same host;
   - `DEMO_PASSPORT_SLUG=2u16M7IejZ1mEFXM`;
   - `CORE_URL` and `CORE_API_KEY`.
4. **Landing content:**
   - the three problem-strip figures with their sources (in `lib/landing.ts`);
   - the team and challenge names for the footer.
5. **Old key.** The leftover secret named `gt-2026-12c` can be deleted. Its matching public key `gt-2026-12c` in `signing_keys` is unused; retire it if you like.

## Added after verification: bill and allocation screens

Two screens the demo path needs did not exist; both now call the existing APIs only (no backend change).

- **Bills** (Upload data → Bills tab, `components/app/BillsPanel.tsx`):
  - upload a PDF or photo (`POST /factories/{id}/bills`, optionally deferred to the monthly batch);
  - a list with status and read confidence;
  - a review with the file beside the editable fields and the points to check in words (`GET /bills/{id}/file`);
  - **Approve** or **Reject** (`PATCH /bills/{id}`), for energy managers and admins; approved bills are read-only.
- **Allocations** (order detail, `components/app/AllocationEditor.tsx`):
  - **Set allocations**: rows of line, period and machine-hours;
  - lines come from `GET /factories/{id}/lines` and the dates default to the order's own period;
  - days become midnight in the factory's time zone through the end of the last day (`lib/zoned.ts`, unit-tested including DST);
  - saves with `PUT /orders/{id}/allocations`.
  An order without a passport now shows this instead of an error.
- **Checked** with Playwright on the hosted data, the bill list and every write intercepted by the test so nothing was written:
  - the review shows the file and the issues in words;
  - approving sends the corrected fields, and an approved bill is read-only;
  - an order without a passport offers the form, and its six real lines load;
  - the dates default correctly, and the PUT body is `2026-11-22T00:00:00+06:00` … `2026-12-05T00:00:00+06:00`;
  - checked in en and bn at 375 and 1280 px.

## Phase 6: the remaining screens

Scheduler, uploads, assistant, orders, settings, audit and knowledge, redesigned with the same calls (no backend change).

- **Scheduler:** a "Day plan" timeline, one lane per job with the peak band shaded. After **Accept**, the blocks slide to their planned times and the peak figure counts down; with reduced motion they just move. Rejecting asks for a reason in a dialog instead of a browser prompt.
- **Orders:** passport status and kg CO₂e per piece, from each order's existing footprint call. An order without a passport answers `404 no_passport`; that is expected and shows as "No passport yet". It's the only console error left in the sweep.
- **Assistant:** sources panel beside the chat (a dialog on phones), the conversation list in a dialog, and "not found" answers shown as a plain notice.
- **Settings:** tabs (tariff, flexible loads, members, AI use), and an invite form that requires an end date for auditors and sends it as end of day in the factory's time zone.
- **Audit:** tabs switch the existing `kind` parameter, with user and action filters over the loaded rows.
- **Knowledge:** form fields, topic chips, and deleting through a confirm dialog.
- **Uploads:** a step indicator for the CSV flow.

**Fixed (bug from before the redesign):** the assistant page crashed ("destroy is not a function") once a thread loaded. Its auto-scroll effect returned the result of `scrollIntoView`, which current Chromium makes a Promise, and React then called that as the cleanup. The effect now has a block body.

**Fixed after the first phase-6 commit:** reloading after **Accept** showed skeletons, which remounted the timeline already in its accepted state, so nothing moved. A reload of the same day now keeps the plan on screen, and the check measures the motion itself: blocks part-way at 90 ms, and the peak between 104 and 75 kW.

**Checked** with Playwright on the hosted data, every write intercepted (3 writes caught, none sent):
- **Scheduler, 18 Dec:** reject needs a reason. Accept sends `status: accepted`; at 90 ms the blocks are mid-move and the peak reads 91 kW on its way from 104 to 75. With reduced motion they are already in place at 120 ms.
- **Orders:** status and kg/piece shown; the order without a passport says so.
- **Knowledge:** the delete dialog is modal with Cancel focused, and cancelling deletes nothing.
- **Audit:** the tabs send `all`/`change`/`mcp`, and the action filter narrows the rows.
- **Settings:** arrow keys move between tabs. An auditor can't be invited without an end date, and the invite body carries the role and end of day in Dhaka.
- **Assistant:** the "not found" notice; a citation opens in the side panel at 1280 px and in a dialog at 375 px.
- **Sweep re-run** on all 14 pages: **0 findings** in 56 page views, and 0 under reduced motion.

## Phase 7: dark mode and phone tables

**Dark mode** for the signed-in app, login and the public passport. The landing page stays as designed.

- **Choosing it:** by default the page follows the device. The user menu has an Appearance choice: Device, Light or Dark. The choice is a browser cookie (`gt_theme`, one year); nothing is stored server-side. The server reads the cookie and sets `<html data-theme>`, so the first paint is already right.
- **How:**
  - New role tokens in `tailwind.config.ts` (`canvas`, `surface`, `fg`, `muted`, `line`, `heading`, `tint-*` and others), each a CSS variable from `app/globals.css`. Screens moved from raw neutrals to these roles. The brand, accent, alert, ink, series and cotton tokens are unchanged.
  - Light values are exactly the old tokens.
  - Dark values are designed on ink.900: cards a step above the page, re-stepped text and hairlines, brand.100/200 headings, deep tints.
  - Brand fills (buttons, the passport header) and the saffron seal keep their brand tokens.
- **Charts:** all chart colours are CSS variables (`components/charts/palette.ts`). In dark, series 4, 5 and 7 step to `#d08e00`, `#e0649a` and `#8068f0`, because the light hex failed the dataviz validator on the dark card. The stepped palette passes the lightness band, CVD separation, normal-vision floor and ≥ 3:1 on `#1c231e`. Grid, axis, peak, and the gaps between stacked bars follow the theme.
- **Always light:** printing (dark values are screen-only), and the landing page (`.light-only`).

**Tables on phones:** under 640 px, each `DataTable` row is a card.
- The first column is the title; the other columns are labelled fields, two to a row, and an odd last field takes the full width.
- Empty fields are left out, and row actions sit at the foot.
- The data tables behind charts keep the sideways scroll (`mobile="scroll"`).

**Checked:**
- **Light mode is unchanged:** every sweep page was pixel-diffed against screenshots taken before phase 7. The only differences are the phone tables (orders, knowledge, audit at 375 px), and the chart x-axis tick labels on the dashboard, which also differ between two runs of the same build.
- **Contrast,** from the CSS variables: in dark, every text role is ≥ 4.5:1 on every surface (lowest: `subtle` on `sunken`, 5.25). Focus ring, provenance lines and chart axis are ≥ 3:1.
  - Light has five pairs that predate phase 7 and were left as they are, because light must not change: `subtle` (ink.500) on the grey fills (4.17–4.48), `faint` (ink.400) at 2.59, and the dashed estimated line at 2.59, which also carries a pattern and a label.
- **Dark-mode DOM scan:** 14 pages (both orders), en and bn, 375 and 1280 px. No light background patches, and no text under 4.5:1 (3:1 for large text) against its real background. The scan was proven by planting a low-contrast paragraph, which it caught on all 14 pages.
- **The 14-page sweep** in light and dark, each with full and reduced motion: 0 findings in each set of 56 page views.
- **20 interaction checks:**
  - choosing Dark switches at once and sets the cookie for a year;
  - a reload stays dark;
  - Device clears the cookie and then follows a change of device setting;
  - arrow keys move between the choices;
  - with JavaScript off, the passport's first paint is dark for the cookie and for the device, and light when Light is chosen on a dark device;
  - a printed passport is light;
  - the landing page stays light with Dark chosen;
  - at 375 px, orders show as two cards with PO, status and kg/piece and no sideways scroll, in en and bn;
  - at 1280 px the table is back;
  - chart data tables still scroll.
- **The phase 6 checks** still pass (3 writes intercepted, none sent).

## Merged with the backend branch (22 Dec)

`claude/greenthread-backend` was merged in before the pull request.
- **Assistant scroll fix:** it had the same fix as phase 6; one copy is kept.
- **Passport:** each emission factor now says whether it is verified against its source, unverified, or estimated from an assumed fuel property. The new estimated-factor note is shown with the other notes.
- **"Estimated" everywhere:** the backend branch renamed "AI-estimated" to "Estimated" on the order page, the PDF and the passport. The redesign's badges now say the same, in English and Bangla ("অনুমিত").

## 25 Dec rehearsal checklist

Use the demo accounts on the hosted project, with the app and the core service running. Run it on a laptop, and once with a phone for the last step.

| # | Who | Do | Expect |
| --- | --- | --- | --- |
| 1 | `energy@` | Sign in. Pick Demo Knit Composite Ltd. | Factory picker cards with this month's t CO₂e and the source bar; the dashboard rail shows "Energy manager". |
| 2 | `energy@` | **Upload data** → **Bills** → upload a bill PDF or photo → **Review** it: check the fields against the file beside them → **Approve bill**. (Meter CSVs are on the other tab.) | The bill appears as "Needs review" with its read confidence and any points to check; after approving it shows "Approved" and its fields lock. Needs the core service to read the bill. |
| 3 | `energy@` | **Dashboard**, 30 days. | Tiles count up; charts draw in; open fixes appear if the core service produced any, with **Mark done** and **Reject…** (a reason is required). |
| 4 | `energy@` | **Scheduler** → build a plan for tomorrow → **Accept**. | Peak before and after, BDT saving and the job list; the plan's status changes to accepted. Needs the core service. |
| 5 | `merch@` | **Orders** → an order without a passport → **Set allocations**: one row per line with its period and machine-hours → **Save allocations** → **Submit for review**. | "No passport yet" becomes the order's footprint and a draft passport; after submitting, the stepper moves to "In review", flags are listed, and the toast says "Sent to the compliance officer." |
| 6 | `compliance@` | Same order → write a note for each blocking flag → **Clear flags and approve**. | Stepper at "Approved"; flags marked cleared with the notes. |
| 7 | `admin@` | Same order → **Sign and publish**. | **The publish moment**: the last thread turns solid, the saffron seal stamps on with the SHA-256. |
| 8 | anyone | **Reports** → Buyer report (PDF) → scan its QR code with a phone. | The public passport opens on the phone: "Verified", the seal draws, kg CO₂e per piece, the source bar, line breakdown, hashes. Try **বাংলায় দেখুন**. |
| 9 | anyone | Landing page on the phone and on a laptop; switch to বাংলা in the footer. | Hero thread draws; "How it works" pins on a laptop and is a plain list on the phone; "See a live passport" opens the demo passport. |
