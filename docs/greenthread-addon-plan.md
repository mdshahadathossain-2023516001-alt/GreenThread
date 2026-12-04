# GreenThread Backend Add-on Plan

> Exported from the PDF the team shared. Text was extracted automatically, so tables are flattened into lines; the PDF is the reference for layout.

```text
GreenThread Backend Add-on Plan
Dec 5, 2026  ·  Someone
This plan adds the frameworks the base backend plan does not use: Pandas, XGBoost,
Google OR-Tools, LangChain, pgvector, Tailwind CSS, Recharts and i18next. Give it to
Claude Code after the base plan is built and its tests pass.
Scope and prerequisites
This plan extends the existing greenthread/  monorepo; it does not change the database
tables, roles, row-level security or passport signing from the base plan.
Must already work
Supabase schema, row-level security and seed data (demo factory, 90 days of
readings, 0.62 t CO2/MWh grid factor).
FastAPI app in services/core/  with ingestion and the ML endpoints /forecast ,
/anomalies , /recommendations .
emissions_hourly  roll-up, order allocation and passport signing.
Next.js app in apps/web/  with the /api/v1  routes.
What this plan adds
Framework Purpose in GreenThread Where the code goes
Pandas One feature pipeline shared
by all models
services/core/ml/features.py
XGBoost Replaces LightGBM for
energy forecasting
services/core/ml/forecast.py
Google OR-
Tools
Peak-load scheduler for
flexible machines
services/core/optimize/
LangChain +
pgvector
Compliance assistant over
standards and buyer rules
services/core/assistant/ , new
Supabase migration
Claude API Language model behind the
assistant and bill extraction
Called through LangChain
Rules for Claude Code
Add new tables only through new files in supabase/migrations/ , each with row-level
security on factory_id .
Keep every new Python dependency pinned in services/core/requirements.txt .
Every new endpoint gets a pytest test; every new migration gets an SQL test for one
allowed and one blocked role.
Never put API keys in code; read them from environment variables
( ANTHROPIC_API_KEY , OPENAI_API_KEY , SUPABASE_SERVICE_KEY ).
Pandas features and XGBoost forecasting
A single Pandas pipeline turns raw readings into model features, and an XGBoost
regressor replaces LightGBM for the hourly energy forecast; the /forecast  endpoint
keeps the same input and output.
Feature pipeline ( ml/features.py )
1. Load emissions_hourly  and production_logs  for the factory into DataFrames (via
the Supabase client, in date chunks).
2. Pivot to one row per line per hour; resample to an hourly index and mark missing
hours.
3. Add features: hour, weekday, shift, holiday flag (Bangladesh public holidays list in
ml/holidays.csv ), pieces planned, lag 1 h, lag 24 h, lag 168 h, rolling 24 h mean.
4. Return a DataFrame plus a feature_version  string saved with each model.
The anomaly model (Isolation Forest) and the scheduler read the same pipeline, so
features are built in one place.
Framework Purpose in GreenThread Where the code goes
Tailwind CSS +
Recharts
Dashboard UI for forecasts,
schedules and the assistant
apps/web/components/
i18next Bangla and English interface apps/web/locales/
Forecast model ( ml/forecast.py )
Pre-training on the judges' data
Train a global model on the UCI Steel Industry Energy Consumption and NIST machine
energy data, then fine-tune per factory once 30 days of its data exist.
Train the machine-fault classifier (XGBoost classifier) on UCI AI4I 2020; its failure
probability feeds the anomaly evidence.
Changes to existing code
Remove LightGBM from requirements.txt ; add xgboost  and pandas .
Keep the /forecast  request and response unchanged so the web app needs no
change.
Add tests/test_forecast.py : the model trains on seed data in under 60 seconds
and beats the baseline.
Item Setting
Model xgboost.XGBRegressor , objective
reg:squarederror
Starting parameters 500 trees, max depth 6, learning rate 0.05, early
stopping 50 rounds
Validation Time-based split: last 14 days held out; never a
random split
Metric MAPE on the hold-out, target under 10% day-
ahead
Baseline Same hour last week; XGBoost must beat it or the
baseline is served
Saved to Supabase Storage
models/{factory_id}/forecast/{version}.json
plus a row in ml_models
OR-Tools peak-load scheduler
The scheduler moves flexible jobs (washing batches, dryers, boiler runs, compressor top-
ups) to hours that lower the factory's peak demand and energy cost, while every job still
finishes before its deadline. It uses the OR-Tools CP-SAT solver on a 15-minute grid for the
next 24 hours.
New tables (one migration)
Model ( optimize/scheduler.py )
Variables: a start slot for each flexible job, as an interval variable of fixed length.
Base load: the XGBoost forecast for each slot (non-flexible machines, lighting,
cooling).
Constraints: each job inside [earliest_start, deadline]; jobs on the same machine do
not overlap ( AddNoOverlap ); optional precedence (washing before drying).
Peak: an integer variable peak_kw  at least as large as base load plus scheduled jobs in
every slot ( AddCumulative -style sum per slot).
Objective: minimize demand_charge × peak_kw + sum of energy cost per slot at the
tariff rate; a weight lets the factory favour peak or cost.
Table Key columns Notes
flexible_loads id, factory_id, line_id, name, power_kw,
duration_min, earliest_start, deadline,
machine_id, can_split
Jobs the factory allows the
scheduler to move
tariffs id, factory_id, name, peak_start,
peak_end, peak_bdt_per_kwh,
offpeak_bdt_per_kwh,
demand_charge_bdt_per_kw
Entered by the factory from its
own electricity tariff
schedules id, factory_id, date, status (draft,
accepted, rejected), peak_kw_before,
peak_kw_after, cost_bdt_before,
cost_bdt_after, kg_co2e_before,
kg_co2e_after
One proposed plan per day
schedule_jobs schedule_id, load_id, start_at, end_at Planned start and end for each
job
Limits: solver time limit 20 seconds; if no feasible plan, return the current order with a
reason.
Endpoints
A nightly job (after run_ml ) calls /optimize/schedule  for every factory with flexible
loads. Savings are counted in reports only after the plan is accepted and the next day's
readings confirm the lower peak.
Tests
A fixture with 6 jobs and a 2-hour peak window: the plan moves all movable jobs out of
the window and the peak falls.
A job with an impossible deadline returns status infeasible  with the job named.
LangChain and pgvector compliance assistant
The assistant answers plant managers' and compliance officers' questions ("What does
our buyer need for Scope 3 reporting?", "Why did kWh per piece rise last week?") using
two sources: retrieved passages from standards and buyer documents, and the factory's
own numbers from GreenThread's tables. Every answer cites its sources, and every
number comes from a tool call, never from the model's memory.
Endpoint Who Purpose
POST /optimize/schedule (FastAPI) Service role Build tomorrow's plan for
one factory and save it as a
draft
GET /api/v1/factories/{id}/schedules?
date= (Next.js)
energy_manager Show the plan with before
and after peak, cost and
CO2e
PATCH /api/v1/schedules/{id} (Next.js) energy_manager Accept or reject; accepted
plans appear in the line
supervisor view
Storage (one migration)
create extension if not exists vector;
create table kb_documents (
  id uuid primary key default gen_random_uuid(),
  factory_id uuid references factories(id),  -- null = shared public document
  title text not null, source_url text, doc_type text,  -- standard,
regulation, buyer_code, internal
  language text default 'en', uploaded_at timestamptz default now()
);
create table kb_chunks (
  id bigserial primary key,
  document_id uuid references kb_documents(id) on delete cascade,
  factory_id uuid,  -- copied from the document for row-level security
  chunk_index int, content text, embedding vector(1536)
);
create index on kb_chunks using hnsw (embedding vector_cosine_ops);
Row-level security: a chunk is readable when factory_id  is null or the user is a member
of that factory. A SQL function match_chunks(query_embedding, factory_id, k)
returns the top k chunks by cosine similarity.
Pipeline ( assistant/ )
Step Tool Setting
Load LangChain PDF and web loaders PDFs uploaded by the factory or added
by an admin
Split RecursiveCharacterTextSplitter 1,000 characters, 150 overlap
Embed OpenAI text-embedding-3-small 1,536 dimensions, matching the column
Store Supabase vector store (pgvector) Writes to kb_chunks  with the service
key
Answer Claude through langchain-
anthropic
Temperature 0, answer only from
retrieved chunks and tool results
Agent tools (factory data)
get_emissions(factory_id, from, to, group_by)  reads emissions_hourly .
get_recommendations(factory_id, status)  reads recommendations .
get_order_footprint(order_id)  reads the latest passport.
get_schedule(factory_id, date)  reads the scheduler's plan.
Tools run with the asking user's Supabase session, so row-level security still applies; the
assistant can never read another factory's data.
Endpoints
Starter documents (public)
GHG Protocol Corporate Standard and Product Standard, the EU ESPR regulation text and
the Commission's textile DPP page, and the ISO 14064-1 summary from a public source.
Add buyer codes only when the factory uploads them.
Tests
Asking about a factory's last-week emissions returns the same number as
emissions_hourly .
A question with no supporting chunk returns "not found in your documents" rather
than a guess.
Endpoint Who Purpose
POST /assistant/documents (FastAPI) factory_admin,
platform admin
Upload and index a
document
POST /assistant/ask (FastAPI, streamed) Factory roles Question in, answer with
citations out
GET
/api/v1/factories/{id}/assistant/threads
(Next.js)
Factory roles Saved conversations (new
assistant_messages
table)
Frontend add-ons
The web app gets screens for the new backend features, styled with Tailwind CSS,
charted with Recharts, and fully translated into Bangla and English with i18next.
Tailwind CSS
Set brand colours in tailwind.config.ts  (deep green primary, saffron accent, red
for alerts) and use only those tokens.
Shared components in apps/web/components/ui/ : Card, StatTile, Badge, DataTable,
EmptyState, Button.
Mobile-first layouts; factory staff often check dashboards on phones.
Recharts dashboards
All charts read units from the API and label axes in kWh, kW or kg CO2e.
i18next (Bangla and English)
Use next-i18next  (Pages Router) or react-i18next  with the App Router; files in
apps/web/locales/en/*.json  and apps/web/locales/bn/*.json , one namespace
per page.
Language switcher in the header; the choice is saved in the user's profile (new
preferred_language  column on a profiles  table).
Chart Data from Chart type
Energy and CO2e over
time by line
/api/v1/.../emissions Line chart, one line per line or
source
Forecast vs actual forecasts  and
emissions_hourly
Line chart, forecast dashed,
actual solid
Schedule before vs
after
schedules , schedule_jobs Stacked area of kW per 15-
minute slot, peak marked
Energy by source emissions_hourly Stacked bar per day (grid, gas,
diesel)
Order footprint
breakdown
Passport payload Horizontal bar by line and
source
Format numbers and dates with Intl.NumberFormat('bn-BD')  and
Intl.DateTimeFormat('bn-BD')  in Bangla mode.
Public passport pages and buyer reports stay in English by default, with a Bangla
toggle.
The assistant answers in the language of the question.
New screens
1. Scheduler: tomorrow's plan, before and after chart, accept or reject buttons.
2. Assistant: chat panel with cited sources that open the document passage.
3. Knowledge base: document list and upload (admins only).
4. Settings: tariff entry and flexible-load list.
Build order and acceptance checklist
Claude Code should build the add-ons in five phases, in this order, and finish each phase's
checks before starting the next.
Checklist
Phase Work Depends on
A Pandas feature pipeline, XGBoost forecast and AI4I
fault classifier
Base ML service
B OR-Tools scheduler: migration, solver, endpoints,
nightly job
Phase A forecasts
C pgvector migration, LangChain indexing, assistant
with tools and citations
Base schema and roles
D Tailwind components, Recharts dashboards, new
screens
Phases A to C endpoints
E i18next Bangla and English across all screens Phase D screens
pytest  and SQL tests pass for every phase; existing base-plan tests still pass.
XGBoost beats the same-hour-last-week baseline on the seed factory's hold-out days.
Prompt to give Claude Code
Read docs/greenthread-backend-plan.md and docs/greenthread-addon-plan.md.
The base plan is already built in this repo. Implement the add-on plan phase
by phase (A to E).
Before each phase, list the files you will create or change. After each
phase,
run all tests, fix failures, and summarise what changed. Do not change
existing
tables or RLS policies except through new migrations.
Save both plans into the repo's docs/  folder (export each doc as Markdown) before
running the prompt.
The scheduler lowers the seed factory's peak kW on the test day and never breaks a
deadline.
The assistant cites a source for every claim and answers numbers only from tools.
A user from factory A cannot read factory B's chunks, schedules or assistant threads.
Every screen works in both Bangla and English with no untranslated text.
No API key appears in the repo or the browser bundle.
```
