# GreenThread backend

Factory energy and emissions tracking for Bangladeshi garment factories, with
signed carbon passports for buyer orders.

| Part | Where | What it does |
|---|---|---|
| Database | `supabase/` | Postgres schema, row-level security, emissions engine, order allocation, passport publishing, cron jobs, storage buckets, seed data |
| Edge Function | `supabase/functions/sign_passport` | Signs a reviewed draft passport with the Ed25519 private key |
| Core service | `services/core` | FastAPI: CSV, MQTT/HTTP meter and bill ingestion, gap filling, XGBoost forecasts, anomalies (with an AI4I fault classifier), recommendations, the OR-Tools peak-load scheduler and the compliance assistant |
| Web app | `apps/web` | Next.js `/api/v1` routes and screens (Tailwind, Recharts, Bangla and English), public passport page `/p/{slug}`, PDF and JSON reports, `/.well-known/greenthread-key` |
| Shared code | `packages/schema`, `packages/passport` | Zod request schemas and generated DB types; canonical JSON + Ed25519 passport crypto |
| Scripts | `scripts/` | 90-day demo data, model pre-training, knowledge-base loader, independent passport verifier, key generator, type generator, SQL test runner, secrets check |
| Plans | `docs/` | The backend plan and the add-on plan this code implements |

## How the pieces fit

```
gateway ──MQTT/HTTP──▶ core ──▶ readings ──rollup_hourly──▶ emissions_hourly ──▶ dashboard (/emissions)
CSV / bill ──/api/v1──▶ core ─┘        bills ──approve──▶ spread by production ─┘
                                                            │
orders + allocations ──allocate_order (gt-alloc-1.0)──▶ draft passport
draft ──publish──▶ sign_passport (Edge Function) ──▶ published passport ──▶ /p/{slug}, report.pdf, report.json
```

- **Access.** Every factory row carries `factory_id`; RLS policies use
  `is_member(factory_id, roles)`. Auditor access ends at `valid_until`. Buyers
  see only published passports of orders shared with their email (`buyer_access`),
  and lose access the moment it is revoked.
- **Keys.** The Next.js app only has the public anon key and runs every query as
  the signed-in user. The Supabase service-role key lives only in the core
  service and Edge Functions. The passport private key lives only in the
  `sign_passport` function's secrets.
- **Emissions.** Energy × versioned emission factor (Bangladesh grid
  0.62 kg CO₂e/kWh), with the factor id stored on every hourly row. Late data or
  a new factor rebuilds the affected days. Bills cover periods without meters and
  are spread over days by production; their rows are marked *estimated*.
- **Allocation (gt-alloc-1.0).** An order's share of a line = its machine-hours
  ÷ the line's logged machine-hours. Shared loads (utilities, lighting, generator)
  are split by output share. `allocation_check` confirms that orders plus
  unallocated output add up to 100% of factory emissions.
- **Passports.** The payload is canonicalised (RFC 8785), hashed (SHA-256) and the
  hash is signed (Ed25519). Published passports cannot be edited; a new version
  supersedes the old one, which still verifies and links to the latest.
- **Audit.** Triggers write every insert, update and delete on business tables to
  `audit_log` (append-only) with the acting user.

## Add-on features

**Forecasting (`app/ml/features.py`, `forecast.py`).** One Pandas feature pipeline
(hourly index with missing hours flagged, Dhaka calendar with Friday rest day and
the Bangladesh holidays in `holidays.csv`, planned pieces, lags of 1/24/168 h,
rolling means) feeds the forecast, the anomaly model and the scheduler. XGBoost
(500 trees, depth 6, learning rate 0.05, early stopping 50) is scored on the last
14 days, never a random split. If it does not beat "same hour last week", the
baseline is served instead. Models are JSON files in
`models/{factory}/forecast/{version}.json`. `scripts/pretrain_models.py` pre-trains
the global model on the UCI Steel data, with no factory data in it, so factories
fine-tune from it once they have 30 days and are scored on days it never saw. The
same script trains the fault classifier on UCI AI4I 2020. `/anomalies` accepts
machine readings and adds the failure probability to anomaly evidence.

**Model files (`app/ml/registry.py`).** Every trained model is saved to Supabase
Storage at `models/{factory_id|global}/{kind}/{version}.json`, and its `ml_models`
row holds that path and `storage_backend`. A missing private bucket is created on
the first upload. Saving a model to local disk alone is refused unless
`ALLOW_LOCAL_MODEL_STORAGE=1`, which is for tests and offline development and logs
a warning. If a model's file is missing when it is needed, the row is marked
`missing_at` and a warning is logged. The forecast then retrains from the
factory's data, or uses the global model when the factory has too little data
and rebuilds it if its file is gone too. `scripts/move_models_to_storage.py`
uploads models that were saved locally.

**Peak-load scheduler (`app/optimize/scheduler.py`).** OR-Tools CP-SAT on a
15-minute grid for one day, with a 20 s limit. The base load is the XGBoost
forecast minus the flexible jobs at their usual times. Constraints: each job's
window, no overlap per machine, precedence, and jobs that can be split into
blocks. No plan may raise the peak above the unscheduled baseline. The objective
is the energy cost (peak and off-peak rates for `rate_mode = 'tou'`, the flat rate
for `'flat'`), plus a weighted, non-money peak-kW term for every class. For
HT/EHT it also includes the day's share of the demand charge on
max(peak, 0.8 × sanctioned load). For LT/MT the demand charge is billed on the
sanctioned load, so moving load never changes it. Costs before and after follow
these BERC rules (`app/optimize/tariff.py`). Peak reduction is reported in kW,
separately from the BDT saving: a lower MT-3 peak with no energy moved out of
17:00-23:00 saves 0 BDT. An infeasible plan keeps the current order and names
the job. Plans are built
nightly after the ML run, and an energy manager accepts or rejects them.
Savings count only once the next day's metered 15-minute peak confirms them.

**BERC tariffs (`supabase/seed_tariffs.sql`).** The five industrial classes are
LT-C1, MT-3, HT-3, EHT-1 and EHT-2. They come from BERC notification
28.01.0000.012.04.003.26.2521 (3 June 2026, BERC order 2026/22) and apply from the
June 2026 bill month, with peak 17:00-23:00. Each factory has a
`sanctioned_load_kw`, a `tariff_class` and a `rate_mode` (`tou` or `flat`). The
demo factories are MT-3: 300 kW for the seed factory and 1,200 kW for each
simulated one, above their simulated 15-minute peaks. Every value was checked against
the notification PDF on 2026-12-12.

**Compliance assistant (`app/assistant/`).** Documents are split into
1,000-character passages (150 overlap), embedded with Gemini `gemini-embedding-2`
or OpenAI `text-embedding-3-small` (see AI providers below) and stored in pgvector
(`kb_chunks`, HNSW). The chat model (Gemini through `langchain-google-genai`, or
Claude through `langchain-anthropic`) answers from retrieved passages `[D#]` and from tools `[T#]`: `get_emissions`,
`get_recommendations`, `get_order_footprint` and `get_schedule`. Tools and search run
as the asking user, so RLS applies. Code enforces the grounding rules:
- an answer must cite a source;
- every number must appear in a source (one rewrite, then the answer is withheld);
- without support the reply is "not found in your documents";
- the reply comes in the question's language.

No `temperature` is set (newer Claude models do not take one), so these checks
replace "temperature 0". `scripts/load_kb.py` indexes the shared starter
documents (`scripts/kb_starter.json`).

**Knowledge base by section (plan 3, phase H).** Documents are split by section:
the PDF outline when there is one, otherwise detected headings (chapters, articles,
annexes, numbered and Markdown/HTML headings). Running page headers and contents
pages are skipped. A section over 1,500 characters is split again with a
150-character overlap, and every piece keeps its section title and path (e.g.
`Scope 2 Guidance > 6 Calculating Emissions > 6.10 Location-based emission factors`),
source, year and topic tags (`app/assistant/topics.py`). A question's topic comes
from a keyword map (English and Bangla), or from the small model
(`TOPIC_MODEL`: Gemini Flash-Lite or Claude Haiku) when no keyword matches. Search returns at most 4 passages
within that topic. If the best one is below 0.75 similarity (0.65 when the question's
keywords name a standard such as Scope 3, PEF or ESPR, because the search then stays
within that standard's documents; `RETRIEVAL_MIN_SIMILARITY` and
`RETRIEVAL_MIN_SIMILARITY_TOPIC`), a knowledge question gets "not found in the
knowledge base" without calling the model. "Our", "we" or "my" alone do not make a
question that names a standard a data question; questions about
the factory's own data still go to the tools. Citations show source, year and
section path.

The emission-factor table (`emission_factors` + `fuel_properties`) and the BERC
tariff table (`tariff_templates`) are written out from the database as
`reference` documents, so answers quote the values the calculations use:
`scripts/load_kb.py --reference`. `EMBEDDINGS_PROVIDER` and `EMBEDDING_MODEL` pick the
embeddings: Gemini or OpenAI at 1,536 dimensions (column `embedding`) or `bge-m3`
(column `embedding_bge`, its own HNSW index). Every chunk records `provider/model` in
`embedding_model`, a search compares only chunks of the query's own model, and
`scripts/reembed_kb.py` re-embeds the chunks after a change. Re-index documents
from plan 2 by section with `scripts/load_kb.py --rechunk`. Two documents are
indexed from copies kept in `kb/manual/` (the only files there that are committed):
the EU PEF Category Rules for Apparel and Footwear, version 3.1 (approved
2025-05-14), from the 2B Policy facilitator package that the Commission's PEF page
links to; and the ESPR, because EUR-Lex refuses automated downloads:

    services/core/.venv/bin/python scripts/load_kb.py \
      --file "EU PEF Category Rules for Apparel and Footwear=kb/manual/pefcr_apparel_footwear_v3.1.pdf" \
      --file "Regulation (EU) 2024/1781 Ecodesign for Sustainable Products Regulation (ESPR)=kb/manual/espr_2024_1781.pdf"

**Prompts and AI cost controls (plan 3, phase I; `services/core/prompts/`, `app/ai/`).**
Each AI task has its own prompt, model and JSON schema: `bill_extraction` (the fast
model, three masked few-shot bills), `passport_writer` and `standards_qa` (the
strong model); topic classification also uses the fast model. Which models those
are depends on `LLM_PROVIDER` (see AI providers below). Language models only
read documents and write explanations; Python checks what they return:
- for an electricity bill, the energy charge (units × the factory's BERC rate)
  plus the demand charge (by the class's demand basis) must be within 15% of the
  billed amount before VAT and other fees. That amount is the printed energy and
  demand charge lines, and no VAT rate is assumed. Otherwise the bill goes to
  human review. Missing charge lines, tariff class, sanctioned load, or (HT/EHT)
  recorded demand also mean review;
- passport text is rejected and regenerated (at most three attempts) if any
  number is not in the payload or a point's `source_ref` is not a payload path;
- standards answers must cite passages that were sent, with numbers from them.

Every reply is validated with Pydantic and retried once. On Claude, system prompts,
few-shot examples and the emission-factor table carry `cache_control`; on Gemini
they are the system instruction at the start of every request (implicit caching).
A bill file's
SHA-256 (`bills.file_hash`) returns the earlier result without a model call, and
the repeat upload waits for review so its energy is not counted twice. Bills sent
with `defer=true` go out monthly through the Message Batches API or the Gemini
Batch API (half price).
`ai_usage` logs tokens and cost for every call; a factory past its monthly limit
(`ai_budgets`, default `AI_MONTHLY_BUDGET_USD`) gets no more calls: bills fall back
to the regex reader and review, and the assistant says the budget is used up.
Settings shows the month's use. A verified passport summary appears on the public
page only while it describes the published payload. The few-shot bills are
synthetic layouts with masked accounts (TODO: replace with redacted real bills).

**AI providers (`LLM_PROVIDER`, `EMBEDDINGS_PROVIDER`; default Gemini).** Every model
call goes to one provider; the Claude and OpenAI code paths stay available.

| Setting | Key needed | Fast model (`BILL_MODEL`, `TOPIC_MODEL`) | Strong model (`PASSPORT_MODEL`, `STANDARDS_MODEL`, `ASSISTANT_MODEL`) |
| --- | --- | --- | --- |
| `LLM_PROVIDER=gemini` (default) | `GEMINI_API_KEY` | `gemini-3.5-flash-lite` | `gemini-4-hydrogen` |
| `LLM_PROVIDER=anthropic` | `ANTHROPIC_API_KEY` | `claude-haiku-5-5` | `claude-sonnet-5-5` |

| Setting | Key needed | Model (1,536 dimensions) |
| --- | --- | --- |
| `EMBEDDINGS_PROVIDER=gemini` (default) | `GEMINI_API_KEY` | `gemini-embedding-2` (or `gemini-embedding-001`) |
| `EMBEDDINGS_PROVIDER=openai` | `OPENAI_API_KEY` | `text-embedding-3-small` |
| `EMBEDDINGS_PROVIDER=hashing` | none | offline word hashing, tests and local development only |

A Gemini key alone runs everything. `scripts/check_gemini.py` checks the key in `services/core/.env` against the real API
(one bill extraction, one topic classification, one embedding pair; well under a cent), and
`scripts/check_env.py` checks the `.env` file itself; neither prints a secret. The Gemini models were chosen from Google's
model list on 2026-12-16: Flash-Lite is Google's model for structured JSON
extraction at scale, and Gemini 4 Hydrogen is the stronger model on the free tier.
`gemini-4-neon` and `gemini-4-carbon` need a paid key; set them per task in the
model variables. Gemini specifics:
- **Bills** are sent as multimodal input: the PDF or image as an `inline_data` part
  with its MIME type, followed by the OCR text. The reply follows the task's JSON
  schema (`response_json_schema`) and is validated with Pydantic as on Claude.
- **Prompt caching.** Gemini 4 models support implicit caching only (explicit
  context caching is not offered on them). The static prompt goes first as the system
  instruction, so a repeated prefix is billed at the cached rate automatically, but
  only when it is at least 4,096 tokens long, which most of these prompts are not.
  Explicit caching (`cachedContents`) is therefore not used. Google announces a 1.25x
  charge on Gemini 4 cache writes from 2027-01-12: update `ai_model_prices` then.
- **Batching.** The monthly bill job uses the Gemini Batch API (inline requests, each
  keyed by its bill id, under 18 MB per batch). If Google refuses the batch (for
  example a model without Batch API on the free tier) or a file is too large for an
  inline request, those bills are extracted one by one, each behind the same budget
  guard.
- **Prices** for Gemini models are rows in `ai_model_prices` (migration
  `20261216000001_gemini.sql`, with the source URL and date), not constants in the
  code; change one with an `UPDATE`. Output prices include thinking tokens, which
  are logged as output in `ai_usage`; cached tokens are logged separately.
- **Free tier.** Google's free tier is free of charge, but Google may use its content
  to improve its products. Bills carry account data: use a paid key for real bills.
  Some Google projects get no free tier at all: every call then fails with "403
  PERMISSION_DENIED: The Gemini API free tier is not available for this project"
  until billing is set up in AI Studio (aistudio.google.com/billing). The service
  shows Google's message as is, bills fall back to the regex reader and review.
- **Embeddings.** `gemini-embedding-2` is called once per text (it merges a list
  into one vector), with Google's task prefixes (`title: none | text: …` for
  passages, `task: question answering | query: …` for questions), at 1,536
  dimensions so it uses the existing `embedding` column. Gemini and OpenAI vectors
  share that column but are never compared with each other. Calls are paced to
  `GEMINI_EMBED_RPM` per minute (default 90; the free tier allows 100), a per-minute
  limit is waited out and a daily one stops `load_kb.py`, which keeps finished
  documents and caches every passage vector as it arrives
  (`services/core/.data/embed-cache.jsonl`), so the next run sends only what is
  missing. After switching
  provider or model, re-embed:

```bash
DATABASE_URL=... EMBEDDINGS_PROVIDER=gemini GEMINI_API_KEY=... services/core/.venv/bin/python scripts/reembed_kb.py
```

**Screens (`apps/web/app/app`).** Sign-in, factory picker, dashboard, orders,
scheduler, assistant (streamed, with cited sources that open the passage),
knowledge base and settings. Tailwind uses only the brand tokens in
`tailwind.config.ts`. Recharts charts take their units from the API and each has
a table view. The categorical palette was checked for colour-vision deficiency.

**Bangla and English.** All screen text is in `apps/web/locales/{en,bn}/*.json`,
one namespace per page. The header switch saves the choice to
`profiles.preferred_language`, and it follows the user to other devices after
sign-in. In Bangla mode, numbers and dates use `bn-BD`. The public passport page
is English by default with a Bangla toggle. The buyer PDF stays English (see
limitations). Tests check that every key exists in both languages, that the
Bangla text is translated, and that screens have no hard-coded English.

## API (`apps/web`, under `/api/v1`)

All bodies are validated with Zod (`packages/schema`). Errors are
`{"error": {"code", "message"}}`. Lists take `limit` (≤ 200) and `cursor` and
return `next_cursor`. Writes are limited to 60 per minute per user (HTTP 429 with
`Retry-After`). Authenticate with `Authorization: Bearer <Supabase access token>`
or the Supabase session cookies.

| Method and path | Role | Notes |
|---|---|---|
| `GET, POST /factories/{id}/members` | members / factory_admin | POST invites; auditors need `valid_until`; admin roles are refused |
| `PATCH, DELETE /factories/{id}/members/{userId}` | factory_admin | role, extra role and end date; not yourself, not an admin |
| `GET /factories/{id}/invites`, `DELETE .../{inviteId}`, `POST .../{inviteId}/resend` | factory_admin | waiting invites; cancel; start the 7 days again |
| `GET, POST /factories/{id}/lines` | member / factory_admin | |
| `GET, POST /factories/{id}/meters` | factory_admin | POST returns the gateway token once |
| `POST /factories/{id}/uploads/csv` | energy_manager | multipart `file` + `mapping` JSON, forwarded to core |
| `GET, POST /factories/{id}/bills` | energy_manager | POST stores the file and returns extracted fields |
| `PATCH /bills/{id}` | energy_manager | correct and approve or reject |
| `GET /factories/{id}/emissions?from&to&group=line,source,day` | factory roles | `group` also takes `hour`, `month` |
| `GET /factories/{id}/recommendations?status=open` | factory roles | ranked by score |
| `PATCH /recommendations/{id}` | energy_manager | `done`, or `rejected` with a reason |
| `GET, POST /factories/{id}/orders` | order roles, auditor, compliance officer / merchandiser | GET lists, POST creates |
| `PUT /orders/{id}/allocations` | merchandiser | returns the new draft and the allocation check |
| `POST /orders/{id}/passports/{version}/publish` | factory_admin | calls `sign_passport` with the user's JWT |
| `GET /orders/{id}/share` | factory_admin, merchandiser, auditor | who the order is shared with |
| `POST /orders/{id}/share` | factory_admin | `{buyer_email, action: grant\|revoke}` (or `buyer_org_id`, from before sharing by email) |
| `GET /orders/{id}/report.pdf`, `report.json` | factory roles, buyer with access | drafts are marked DRAFT and only factory roles can see them |
| `GET /orders/{id}/catalogue` | factory_admin, merchandiser, auditor | is the product in the catalogue |
| `PUT /orders/{id}/catalogue` | factory_admin | `{listed: true\|false}`; needs a published passport |
| `GET /catalogue`, `GET /catalogue/{slug}/report.pdf` | signed in | products that factories listed: name, factory, city, CO2e per piece, passport; no PO number or quantity (the public passport page does show them) |
| `GET /buyer/orders` | signed in | orders shared with the caller's confirmed email |
| `GET /invites`, `POST /invites/{inviteId}` | signed in | your own waiting invites; `{accept: true\|false}` |
| `POST /factories`, `POST /buyer-orgs` | nobody | always 403: made only in Supabase (see Accounts and sign-in) |
| `GET /factories` | signed in | your factories and your role in each |
| `GET /factories/{id}/forecasts?from&to` | energy roles, auditor | hourly forecast (80% band) next to the metered actual |
| `GET /orders/{id}/footprint` | factory roles, buyer with access | breakdown by line and source from the passport |
| `GET, POST /factories/{id}/schedules?date=` | members / energy roles | the day's plan with before/after peak, cost, CO₂e; POST builds one now |
| `PATCH /schedules/{id}` | energy_manager | accept, or reject with a reason |
| `GET, POST /factories/{id}/tariffs` | members / energy roles | the active tariff from the factory's bill |
| `GET, POST /factories/{id}/flexible-loads`, `PATCH, DELETE /flexible-loads/{id}` | members / energy roles | jobs the scheduler may move |
| `POST /factories/{id}/assistant/ask` | factory roles | streamed answer with citations (server-sent events) |
| `GET /factories/{id}/assistant/threads`, `GET, DELETE /assistant/threads/{id}` | author only | saved conversations |
| `GET, POST /factories/{id}/kb/documents`, `DELETE /kb/documents/{id}` | members / factory_admin | knowledge base |
| `GET /admin/security?event&page` | platform admin | failed and blocked sign-ins, admin grants, status changes, alerts |
| `GET, PUT /profile` | signed in | interface language (`en` or `bn`) |

Public: `GET /p/{slug}` (page with Verified / Not verified),
`GET /p/{slug}/payload.json`, `GET /.well-known/greenthread-key`.

The core service (`services/core`, FastAPI) is internal and checks `X-Core-Key`:
`/forecast`, `/anomalies`, `/recommendations`, `/fill-gaps`, `/extract-bill`,
`/ingest/csv`, `/ingest/bill`, `/optimize/schedule`, `/jobs/*` and `/health`. The
assistant endpoints `/assistant/ask` and `/assistant/documents` also need the
user's Supabase access token, which the core service verifies. Gateways post readings to
`/ingest/readings` with their own token.

## Accounts and sign-in

Supabase Auth is the only identity system; the plan is
`docs/greenthread-auth-roles-security-plan.md` (built). Screens: `/login`, `/signup`, `/check-email`, `/forgot-password`,
`/reset-password`; `/auth/confirm` finishes the emailed links and `/auth/callback` Google sign-in.
`/account-blocked` explains a suspended or banned account, and `/two-step`
asks for the code of two-step sign-in. `/app/settings` is a person's own security page.

- **Admin roles** (`factory_admin`, `platform_admin`) are granted only in
  Supabase, in the SQL Editor. The app has no way to do it, and the database refuses every
  other attempt, also direct calls to Supabase (`20261224000003_admin_lockdown.sql`). Each
  grant and removal is written to `audit_log` with the database user. The person needs an
  account with a confirmed email first:

  ```sql
  -- a new factory with its first admin
  select public.admin_create_factory('Demo Knit Ltd', 'BD', 'Gazipur', null, 'Asia/Dhaka', 'owner@example.com');
  -- another admin for a factory, or take it away again (a factory keeps at least one)
  select public.grant_factory_admin('<factory id>', 'person@example.com');
  select public.revoke_factory_admin('<factory id>', 'person@example.com');
  -- GreenThread staff: /app/admin/users and /app/admin/security (they must set up two-step sign-in)
  insert into public.platform_admins (user_id) select id from auth.users where email = 'you@example.com';
  ```

- **Other roles** are given by the factory admin under Settings > Members: energy manager,
  merchandiser, auditor (always with an end date) and compliance officer, which can also be
  held beside another role. Members and invites change only through audited functions;
  nobody changes their own role.
- **Separation of duties:** whoever drafted a passport, or last allocated its order, cannot
  approve it, even as compliance officer.
- **Invites.** Nobody gets a role without accepting it: the invited person signs up or signs
  in with that email, confirms it, and accepts or declines at `/app`. The inviting admin gets
  the same answer whether or not the email has an account. An invite works for 7 days; the
  admin copies its link, renews it or cancels it. GreenThread does not email invites.
- **Everyone is a buyer.** A new account is a buyer. It sees the product catalogue (only what a
  factory admin listed, `20261225000001_product_catalogue.sql`), and no order until a factory admin
  shares an order with its email, on the order's page. Only the person with that confirmed
  email then sees the published passport at `/app`, until the factory stops sharing
  (`20261224000005_everyone_is_a_buyer.sql`). Factory roles come on top, by invite. There is no
  buyer admin and no buyer verification. GreenThread does not email buyers.
- **Status** (`profiles.status`): `restricted` reads but changes nothing; `suspended` and
  `banned` are signed out everywhere and read nothing. The database enforces it, also for
  direct calls to Supabase (`20261224000002_account_status.sql`). A new table that signed-in
  people can use needs its "blocked accounts are shut out" policy and its
  `account_must_be_active` trigger; `22_account_status.sql` fails without them.
- **Platform admins** change a status at `/app/admin/users`, always with a reason, recorded
  in `auth_events`. This is not a factory role. Without two-step sign-in they are only
  asked to set it up.
- **Two-step sign-in** (a code from an authenticator app) is set up at `/app/settings`:
  required for platform admins, optional for everyone else. Once it is on, the database
  itself refuses a session without the code, also for direct calls to Supabase
  (`20261224000006_sign_in_security.sql`). For a lost phone, check who is asking, then:

  ```sql
  delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'person@example.com');
  ```

- **Sign-in records** (`auth_events`): database triggers on Supabase Auth's tables record
  sign-ins, password and Google changes, two-step sign-in and accepted invites. Networks are
  shortened (`/24`, IPv6 `/48`); passwords, tokens and links are never stored. People see
  their own at `/app/settings`; platform admins see failed and blocked sign-ins, admin grants
  and status changes at `/app/admin/security`, with an alert when one network fails more
  than 20 times in 15 minutes.
- **Wrong passwords:** after 10 for one email, or 50 in all, from one network in 15 minutes,
  the sign-in page makes that network wait. The page asks and reports to the database, so a
  program that calls Supabase directly meets only Supabase's own rate limits (dashboard,
  Authentication > Rate Limits), and its failures are not recorded.
- **Sessions** not used for 7 days end at the nightly `end_stale_sessions` job. "Sign out of
  all devices" ends them at once; a copied token still works on Supabase directly for up to an hour, unless
  the account is suspended or banned.
- **Web requests:** every page has a Content-Security-Policy with its own nonce (`proxy.ts`,
  `lib/csp.ts`), so a new outside script, image or connection must be added there. Writes with
  another site's `Origin` get 403 `bad_origin`. Uploads are checked by their first bytes. The
  core service refuses bodies over 60 MB.
- **Reasons:** each field has its own message, and every Supabase error code its text
  (`lib/auth-rules.ts`, `errors` in `locales/*/auth.json`). A code nobody planned for shows a general
  message and is logged on the server. A wrong password and an unknown email get the same answer at
  sign-in; `/forgot-password` does say when an email has no account (`reset_refused`), within the
  limits above.
- **Server faults** name their kind (database unreachable, too slow, busy, missing a migration,
  analysis service) and a reference; search the Vercel or Railway log for it to find the cause.
- **Passwords** are 8 characters to 72 bytes (Supabase's limit; a Bangla letter is 3
  bytes), with a capital letter, a small letter, a digit and a symbol.
  The rules are in `apps/web/lib/validation/password.ts`, used by the forms and the server, and
  again in Supabase's settings. A reset signs out every device.
- **Google.** "Continue with Google" shows only while the Google provider is enabled in
  Supabase Auth (read from its public settings, kept for a minute). Supabase links by
  Google ID, then by verified email, else creates an account without a role. Linking to
  an account whose email was never confirmed removes its password and old links first.
- **Local emails** arrive in Mailpit at http://127.0.0.1:54324, never in a real inbox. A new
  account must open its link first, as in the hosted project. For real email, fill in
  `[auth.email.smtp]` in `supabase/config.toml`.
- **Local secrets** (Google client, SMTP password) go in `supabase/.env`, which git ignores; the names are in
  `supabase/.env.example`. After a change run `npx supabase stop`, then `npx supabase start`.
- `supabase/config.toml` needs a current Supabase CLI (the inbox is `[local_smtp]`).

The hosted project is set in the Supabase dashboard, not by `config.toml`:

1. **URL Configuration:** the site address, and three redirect URLs: `<site>/auth/callback`,
   `<site>/auth/confirm` and `<site>/auth/confirm?next=/reset-password`. Add them before a version
   of the app that uses them goes live: Supabase sends anyone else to the front page.
   The web app's `PUBLIC_SITE_URL` must be the same address.
2. **Email:** confirmation on (keep it on), links valid for 1 hour, minimum password
   length 8 with lower and upper case, digits and symbols.
3. **SMTP:** Authentication > Emails > SMTP Settings. Supabase's own sender is for testing: officially
   it mails only the project's team, a few emails an hour. With your own SMTP the limit starts at 30
   an hour (Authentication > Rate Limits). New free projects can edit templates only after this.
4. **Email templates:** paste `supabase/templates/confirmation.html` and `recovery.html`, once a
   version of the app with `/auth/confirm` is live. Supabase's default links work too, but only
   in the browser that asked for them.
5. **Google (optional):** create an OAuth client (Web application) in Google Cloud Console
   with the redirect URI `https://<project>.supabase.co/auth/v1/callback` (and
   `http://127.0.0.1:54321/auth/v1/callback` for local use), then enter its
   client ID and secret under Authentication > Sign In / Providers > Google. Neither goes in this
   repo or in Vercel.
6. **Two-step sign-in:** Authentication > Multi-Factor: TOTP (app authenticator) enabled.
7. **Leaked passwords:** Authentication > Passwords: turn on leaked-password protection, if
   the plan has it.

`SUPPORT_EMAIL` (optional, in the web app's environment) is the address shown on
`/account-blocked`. Without it the page says to contact the GreenThread team or the factory admin.

## Running it locally

Requirements: Node 22.18+, Python 3.12+, Postgres 15+ (or the Supabase CLI with Docker).

### With the Supabase CLI

```bash
supabase start
```

```bash
supabase db reset
```

`db reset` applies the migrations and `supabase/seed.sql`, including demo users
(`admin@`, `energy@`, `merch@`, `auditor@`, `compliance@`, `buyer@demo.greenthread.test`,
password `greenthread-demo`). Then fill in the env files:

```bash
cp services/core/.env.example services/core/.env
```

```bash
cp apps/web/.env.example apps/web/.env.local
```

```bash
cp supabase/functions/.env.example supabase/functions/.env
```

Create a signing key; the script prints the secrets and the SQL that publishes the
public key:

```bash
node scripts/gen_signing_key.mjs gt-2026-12
```

Pre-train the global forecast and fault models (downloads the UCI datasets), and
index the starter documents for the assistant (needs `GEMINI_API_KEY`, or
`OPENAI_API_KEY` with `EMBEDDINGS_PROVIDER=openai`):

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres services/core/.venv/bin/python scripts/pretrain_models.py
```

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres services/core/.venv/bin/python scripts/load_kb.py --reference
```

Load 90 days of synthetic meter data (needs the core service's Python packages):

```bash
cd services/core && python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
```

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres services/core/.venv/bin/python scripts/seed_readings.py --days 90
```

Run the services:

```bash
cd services/core && .venv/bin/uvicorn app.main:app --port 8000 --env-file .env
```

`--env-file .env` loads `services/core/.env` (keys such as `GEMINI_API_KEY`) for the service.
The scripts in `scripts/` read the same file themselves; a variable set in the shell wins, and
`GREENTHREAD_ENV_FILE` points them at another file (or `none` to skip it).

```bash
supabase functions serve sign_passport --env-file supabase/functions/.env
```

```bash
npm install && npm run dev
```

For pg_cron to reach the core service, set `app_settings.core_url` and
`app_settings.core_api_key` in the database.

Check the whole path once the services run (the anon key is in `supabase status`):

```bash
SUPABASE_ANON_KEY=... services/core/.venv/bin/python scripts/demo_path.py
```

It signs in as the energy manager, merchandiser, compliance officer, factory admin
and buyer and goes through bill upload and review, the emissions dashboard, a
schedule, an order, review, signing, the buyer's view and the public page, through
the same `/api/v1` routes the screens use. With a real AI key and the knowledge
base loaded, `scripts/live_check.py` asks four standards questions (one with no
answer in the documents) and reads the three example bills, and prints the
answers, citations, extracted fields and the `ai_usage` cost.

### Plain Postgres (tests only)

`supabase/tests/shim/supabase_shim.sql` stands in for Supabase's roles and
`auth` schema, so the schema and its tests run on any Postgres 15+.

## Tests

```bash
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres ./scripts/test_db.sh
```

```bash
cd services/core && TEST_DATABASE_ADMIN_URL=postgresql://postgres@127.0.0.1:5432/postgres .venv/bin/python -m pytest -q tests
```

```bash
services/core/.venv/bin/python -m pytest -q scripts/tests
```

Accounts, members and the admin lockdown in a real browser, on a local stack only (the file's
header says what it needs):

```bash
WEB_URL=http://localhost:3000 SUPABASE_ANON_KEY=... node scripts/e2e_accounts.mjs
WEB_URL=http://localhost:3000 SUPABASE_ANON_KEY=... node scripts/e2e_auth.mjs      # the account forms and both emails
```

```bash
npm run typecheck && npm test && npm run build
```

After changing a migration, regenerate the shared types (CI fails if they are stale):

```bash
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres PYTHON=services/core/.venv/bin/python ./scripts/gen_types.sh
```

After a build, check that no key is committed or shipped to the browser:

```bash
./scripts/check_secrets.sh
```

The SQL tests need Postgres with pgvector (CI uses the `pgvector/pgvector:pg15` image).

GitHub Actions (`.github/workflows/ci.yml`) runs all of the above on every pull
request. `migrations.yml` pushes migrations and deploys `sign_passport` after CI
passes on `main`, once the `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD` and
`SUPABASE_PROJECT_REF` secrets are set.

## Verifying a passport without trusting the website

```bash
curl -sO https://<site>/p/<slug>/payload.json
```

```bash
python scripts/verify_passport.py payload.json --key-url https://<site>/.well-known/greenthread-key
```

## Status against the plan's "done when" list

| Check | Status |
|---|---|
| SQL isolation tests | Pass: factory B sees nothing of A; an expired auditor sees nothing; buyers see only shared, published passports and nothing after revoke (`01_rls.sql`) |
| 90 days of dashboard data | `seed_readings.py`: about 1.16 M minute readings, 91 days of hourly emissions, about 239 t CO₂e |
| CSV and bill land with quality flags | Pass in core tests: raw, filled and estimated rows; every bill waits for a person to approve it |
| 5 ranked recommendations | The seeded data gives 7 ranked fixes, including the injected compressor leak, night load and Friday running |
| Two orders sum with unallocated output | Pass: `03_allocation.sql` checks hand-calculated values; `allocation_check` returns ok on the seeded data |
| One changed byte shows Not verified | Pass in `packages/passport`, `apps/web` and Python verifier tests |
| Full demo path through the API | Each layer is tested on its own (see below) |
| Dashboard query under 1 s | About 130 ms for 90 days grouped by line, source and day, under RLS |

Add-on checklist:

| Check | Status |
|---|---|
| pytest and SQL tests pass for every phase; base tests still pass | Pass: 10 SQL test files, 49 core tests, 3 verifier tests, 20 TypeScript tests |
| XGBoost beats same-hour-last-week on the hold-out | Pass on the 90-day demo factory: hourly WAPE 0.079 vs 0.091, daily MAPE 4.2% vs 5.1% (target under 10%); `test_forecast.py` checks it on 45 days in under 60 s |
| Scheduler lowers the seed factory's peak and never breaks a deadline | Pass: tomorrow's peak 245.7 → 225.0 kW and about 1,860 BDT/day cheaper; the 6-job fixture moves every job out of a 2-hour peak window; an impossible deadline returns `infeasible` and names the job |
| Assistant cites a source for every claim and takes numbers only from tools | Enforced in code and tested with a scripted model; the "last week" emissions answer equals the `emissions_hourly` sum |
| Factory A cannot read factory B's chunks, schedules or threads | Pass: `07_scheduler.sql`, `08_assistant.sql` and the assistant tests |
| Every screen in Bangla and English | Pass: key parity, translated values and no hard-coded English are all tested; reviewed in screenshots |
| No API key in the repo or the browser bundle | Pass: `scripts/check_secrets.sh`, also run in CI |

Plan 3 checklist (`docs/greenthread-backend-plan-3.md`, phases F to J):

| Check | Status |
|---|---|
| All tests from plans 1 and 2 still pass | Pass: 15 SQL test files, 116 core tests, 3 verifier tests, 22 TypeScript tests |
| No passport can be signed without compliance-officer approval | Pass: `publish_passport` and the `sign_passport` Edge Function require `approved` (`04_passports.sql`, `12_compliance.sql`) |
| Every value in a passport payload has source_type, confidence and source_ref | Pass: checked for every figure in `12_compliance.sql` |
| A simulated 40% drop in kWh per piece raises a plausibility flag | Pass: `12_compliance.sql` |
| The same bill uploaded twice calls the model once | Pass: `test_ai.py` (the repeat is also held for review as a duplicate) |
| A standards question with no matching chunk returns "not found" | Pass: `test_kb_sections.py`, without a model call |
| Every number in passport text matches the payload | Pass: `test_ai.py`; mismatching text is regenerated, then rejected |
| MCP: same numbers as the routes, buyer refused, verify without a token, no published drafts | Pass: `test_mcp.py`, `15_mcp.sql` |

**GreenThread MCP server (plan 3, phase J; `services/mcp/`).** Six tools for AI
assistants (`extract_bill`, `calculate_emissions`, `detect_anomalies`,
`suggest_schedule`, `generate_passport`, `verify_passport`) over streamable HTTP at
`/mcp`, in the same process as the core service. Each request carries the user's
Supabase token and every query runs as that user. Write tools create only drafts;
nothing deletes or publishes. Every call is logged to `mcp_tool_calls`, with inputs
stored only as a hash, and the web app's Audit tab lists these calls next to the
audit log. See `services/mcp/README.md`.

## Known limitations

- **Assumed fuel densities.** Diesel 0.84 kg/L and natural gas 0.68 kg/m3 (about
  15 C, near-pure methane; Bangladesh gas is 95-99% methane) are assumptions
  (`fuel_properties.status = 'assumption'`), not measured values. The gas and
  diesel factors derived from them are marked estimated: passport figures that
  use them show "Estimated", never "Measured", and the compliance officer sees an
  `estimated_factor` flag. Replace them with the Titas / Petrobangla gas analysis
  (density at billing reference conditions) and the BPC / BSTI diesel
  specification, then run `derive_fuel_factor()`. The per-TJ factors and calorific
  values themselves are verified (IPCC 2006 GL via EU 2018/2066 Annex VI).
- **Other reference data.** The grid factor (0.62 t CO2/MWh) is a project decision
  whose published source still has to be recorded; the LPG factor is unverified;
  benchmarks and material factors in `seed.sql` are placeholders to check against
  Climate TRACE and the open LCA sources before a public demo.
- **Live AI checks.** `scripts/live_check.py` passed on 2026-12-22 against the
  hosted project with a real Gemini key: the PEF (PEFCR section 5.7), ESPR
  (Annex III) and Scope 2 (sections 4.1 and 1.5) questions were answered with
  cited passages, and the unanswerable question came back "not found". The DESCO
  (42,500 kWh) and Titas (3,100 m3) bills were read by the model; the REB bill,
  which prints only meter readings, went to review with no units, as its
  few-shot example teaches (the model does not do the subtraction). Cost of the
  whole run: USD 0.046. Still tested offline only: passport text, questions that
  use the data tools, the monthly Gemini batch and the MCP server.
- **Knowledge base content.** All ten starter documents are indexed on the hosted
  project (2,476 passages, `gemini-embedding-2`), PEFCR v3.1 and ESPR from local
  copies in `kb/manual/`. Those two PDFs are not in the repository yet, so a new
  environment needs them copied in (or committed) before `load_kb.py --file`. The textile DPP page and the
  ISO 14064-1 summary are the closest public substitutes found. On Gemini's free
  tier embeddings stop at 1,000 requests a day per model; `load_kb.py` caches
  every vector, so rerunning after the daily reset finishes the job.
- **Few-shot bills.** The DESCO, Titas and REB examples in
  `services/core/prompts/examples/` are synthetic layouts with masked accounts.
  Replace them with redacted real bills (no full account or meter number, name,
  address, phone or readable QR code).
- **End-to-end runs.** The demo path (`scripts/demo_path.py`: bill upload and
  review, dashboard, schedule, order, review, signing, buyer view, public
  verification, as the energy manager, merchandiser, compliance officer, factory
  admin and buyer) passed on 2026-12-20 on a stack of GoTrue, PostgREST, the
  `sign_passport` function under Deno, the core service and the web app, with the
  screens checked in a browser. That stack used a small stand-in for Supabase
  Storage (no Storage RLS policies) and no pg_cron; run the script once on
  `supabase start` or the hosted project to cover those.
- **Bill extraction without AI.** Without the `LLM_PROVIDER` key a regex extractor
  reads the bill (capped at 0.5 confidence). It
  handles the example layouts, including Bangla digits and readings-only REB
  bills, but not every utility's format.
- **Forecasting.** On the synthetic data XGBoost beats the baseline by a modest
  margin; real factory data will decide its value, and the baseline is served
  whenever it is better. Pre-training uses UCI Steel only; the NIST machine energy
  data named in the plan has no URL here (add it with `--energy-csv`). One
  forecast test compares daily error against the baseline on data generated up to
  the current hour, so its result can change with the time of day it runs.
- **Holidays.** Lunar holiday dates in `holidays.csv` are approximate. Check them
  against the government gazette each year.
- **Fault classifier.** It needs machine condition readings (temperatures, rpm,
  torque, tool wear) that factories do not send yet. Until they do, it adds
  nothing to the anomaly evidence.
- **Bangla.** The translations were written for this project and should be
  reviewed by a native speaker before launch. The buyer PDF stays English,
  because pdf-lib cannot shape Bangla script correctly. Recommendation titles and
  API errors are translated by type and code. Factory-entered names, such as
  lines and jobs, are shown as entered.
- **Optional extensions.** TimescaleDB, pg_cron, pg_net and Storage are used when
  present and skipped otherwise. Supabase no longer offers TimescaleDB on
  Postgres 17, where `readings` uses a BRIN index instead.
