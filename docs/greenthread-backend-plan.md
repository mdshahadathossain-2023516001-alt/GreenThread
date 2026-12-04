# GreenThread Backend Plan

> Exported from the PDF the team shared. Text was extracted automatically, so tables are flattened into lines; the PDF is the reference for layout.

```text
GreenThread Backend Plan
Dec 5, 2026  ·  Someone
The GreenThread backend is Supabase (Postgres, Auth, Storage) for data and security,
Next.js route handlers for the app API, and a Python FastAPI service for ingestion and
machine learning.
Services
GreenThread runs as four small services around one Supabase database, so each part can
be built and deployed separately.
GreenThread backend services · 3 layers around one database
Service Language and host Responsibility
Next.js API
routes
TypeScript on Vercel Factory, order, passport and report
APIs for the web app; calls Supabase
with the user's session
In the MVP, ingestion and ML share one FastAPI app to save hosting cost; they split once
meter traffic grows.
Database schema
Every table that holds factory data has a factory_id  column, which is what row-level
security filters on. All IDs are UUIDs and all times are stored in UTC.
Service Language and host Responsibility
Ingestion
service
Python FastAPI on Railway or
Render
Subscribes to MQTT, accepts CSV
and bill uploads, cleans readings,
writes to Postgres
ML service Python FastAPI (same container
as ingestion in the MVP)
Forecasts, anomaly detection,
recommendation ranking
Scheduled
jobs
Supabase pg_cron plus Edge
Functions
Hourly emissions roll-up, nightly ML
runs, passport signing
Report builder Next.js route with a PDF library Buyer PDFs and DPP-ready JSON,
stored in Supabase Storage
Table Key columns Notes
factories id, name, country, city, mib_id,
created_at
One row per factory
(tenant)
factory_members user_id, factory_id, role Links Supabase Auth users
to factories with a role
lines id, factory_id, name, type (cutting,
sewing, washing, finishing, utility)
Production lines and shared
utilities
meters id, factory_id, line_id (nullable),
energy_source, unit, device_id
One meter per energy
source per line; null line =
whole factory
readings meter_id, ts, value, quality (raw,
filled, estimated)
TimescaleDB hypertable, 1-
minute rows, primary key
(meter_id, ts)
Table Key columns Notes
bills id, factory_id, period_start,
period_end, energy_source,
quantity, unit, cost_bdt, file_path,
extraction_confidence
Bill uploads and their OCR
results
production_logs id, line_id, date, shift, pieces,
machine_hours
Output per line and shift,
used for allocation and per-
piece metrics
emission_factors id, country, energy_source,
kg_co2e_per_unit, unit, year,
source_url
Versioned, never edited in
place
emissions_hourly factory_id, line_id, hour,
energy_source, energy, kg_co2e,
factor_id
Roll-up table the dashboard
reads
recommendations id, factory_id, line_id, type,
saving_kwh, saving_bdt,
saving_kg_co2e, confidence,
status (open, done, rejected),
evidence jsonb
Written by the ML service
orders id, factory_id, buyer_org_id,
po_number, product, pieces,
start_date, end_date
Purchase orders
order_allocations order_id, line_id, period_start,
period_end, machine_hours
Which lines made the order
and for how long
passports id, order_id, version, status (draft,
published, superseded), payload
jsonb, sha256, signature,
public_slug, published_at
Published rows are read-
only
buyer_orgs and
buyer_access
buyer_org_id, order_id,
granted_by, granted_at,
revoked_at
Per-order sharing that the
factory controls
audit_log id, factory_id, actor_id, action,
entity, entity_id, at, diff jsonb
Append-only record of
every change
Auth, roles and row-level security
Supabase Auth handles sign-up and login (email and password, plus magic links), and
Postgres row-level security decides what each user can see.
Policy pattern
A helper function is_member(factory_id, roles[])  checks factory_members  for the
current auth.uid() . Each table gets policies built from it, for example:
Table Key columns Notes
forecasts factory_id, line_id, hour,
kwh_forecast, model_id,
created_at
Written by the ML service
ml_models id, factory_id (nullable), kind,
version, trained_from, trained_to,
test_error, file_path
Null factory_id = the global
model
Role Can read Can write
factory_admin Everything in their factory Members, lines, meters, settings,
passports
energy_manager Readings, emissions,
recommendations
Bills, production logs,
recommendation status
merchandiser Orders, emissions summaries Orders, allocations, passport
drafts
buyer Published passports and reports
for orders shared with their buyer
org
Nothing
auditor Read-only access to one factory
for a set period
Nothing
service Everything (server-side key only) Readings, emissions,
recommendations, signatures
create policy "members read readings" on readings for select
  using (exists (select 1 from meters m
    where m.id = readings.meter_id and is_member(m.factory_id,
array['factory_admin','energy_manager'])));
create policy "buyers read shared passports" on passports for select
  using (status = 'published' and exists (select 1 from buyer_access b
    where b.order_id = passports.order_id and b.revoked_at is null
      and b.buyer_org_id = current_buyer_org()));
The service role key lives only in the FastAPI service and Edge Functions, never in the
browser.
Published passports have no update policy at all, so even an admin cannot change
them; corrections create a new version.
The public verification route reads through a security-definer function that returns
only the public fields of one passport by public_slug .
Data ingestion
GreenThread accepts data three ways, and all three end as rows in readings  or bills
with a quality flag.
Path How it arrives Processing Lands in
Live
meters
Gateway publishes JSON to MQTT
topic gt/{factory_id}/{meter_id}
every 60 s
Check device token,
range checks (no
negative or impossible
values), deduplicate by
(meter_id, ts)
readings,
quality = raw
CSV
upload
Energy manager uploads a meter
export or logger file in the web app
Column mapping
screen, unit conversion,
timezone set to
Asia/Dhaka then stored
as UTC
readings,
quality = raw
Message format (MQTT)
{"meter_id": "uuid", "ts": "2026-12-05T08:15:00Z", "value": 12.48, "unit":
"kWh", "seq": 10452}
Rules
Gaps up to 1 hour are filled by linear interpolation; longer gaps are filled by the ML
model and marked filled .
Late data (gateway offline) is accepted for up to 7 days and triggers a re-run of that
day's emissions roll-up.
Each gateway has its own token, stored hashed; a revoked token stops ingestion at
once.
For the MVP, a seeding script writes 90 days of synthetic minute data built from the
UCI steel and MetroPT-3 patterns instead of live MQTT.
Emissions engine and order allocation
Emissions are always calculated, never predicted: energy times a stored emission factor,
recorded with the factor's ID so every number can be traced.
Jobs
Path How it arrives Processing Lands in
Bill
upload
Photo or PDF of a DESCO, DPDC,
REB or Titas bill
Tesseract OCR, then a
language model
extracts period,
quantity, unit and cost;
confidence under 0.9
goes to a human check
bills
Job Schedule What it does
rollup_hourly Every hour at :05 (pg_cron) Sums last hour's readings per line and
source into emissions_hourly , using
the factor valid for that date
Allocation steps
1. For each line in order_allocations , take that line's emissions_hourly  rows in the
period.
2. Share = the order's machine-hours on the line divided by all machine-hours on the line
in that period (from production_logs ).
3. Add the order's share of shared loads (utilities, lighting, offices) by its share of
factory output.
4. Sum to total kg CO2e, divide by pieces for kg CO2e per garment, and compute the
data-quality score (share of metered vs filled vs estimated energy).
5. A check confirms that all orders plus unallocated output add up to 100% of factory
emissions for the period.
The allocation runs as a Postgres function so it stays inside one transaction and can be
tested with SQL fixtures.
ML service
The ML service is a FastAPI app that reads from and writes to Supabase with the service
key; the web app never calls it directly.
Job Schedule What it does
rollup_bills On bill approval Spreads a monthly bill across days by
production, for factories without
meters (quality = estimated)
recompute_day On late data or factor change Rebuilds one factory-day of
emissions_hourly
run_ml Nightly at 02:00 Asia/Dhaka Calls the ML service for forecasts,
anomalies and recommendations
allocate_order When a merchandiser submits
allocations
Computes the order footprint and
creates a passport draft
sign_passport When an admin publishes a
draft
Freezes the payload, hashes and signs
it, sets status to published
Models
Forecast: Prophet baseline, then LightGBM with hour, weekday, shift, production plan
and temperature features.
Anomalies: Isolation Forest on kWh per piece and night-time load, plus fixed rules a
factory can switch off.
Recommendations: a rule library (compressed-air leaks, boiler blowdown, idle
machines, power factor, lighting) scored by forecast saving and payback.
Training and retraining
1. Start with models pre-trained on the challenge datasets (UCI AI4I 2020 for machine
faults, NIST machine energy data, Kaggle Bosch for line flow and rework) plus UCI
Steel Industry Energy Consumption and MetroPT-3 for factory load.
2. After 30 days of a factory's data, train a per-factory forecast model; keep the global
model as a fallback.
3. Retrain weekly; save each model to Supabase Storage with its version, training
window and test error in an ml_models  table.
4. Recommendations a factory rejects are stored with the reason and lower that rule's
score for that factory.
Endpoint Input Output
POST /forecast factory_id, horizon (day
or week)
Hourly kWh forecast per line, written
to a forecasts  table
POST /anomalies factory_id, date range Flagged events (night load, idle
compressors, load per piece spikes)
with evidence
POST
/recommendations
factory_id Ranked fixes with saving_kwh,
saving_bdt, saving_kg_co2e,
confidence
POST /fill-gaps meter_id, gap start and
end
Filled readings marked filled
POST /extract-bill bill_id Extracted fields and confidence
GET /health none Model versions and last training date
Passport signing and verification
A published passport is a frozen JSON document with a SHA-256 hash and an Ed25519
signature, so anyone can check it has not changed since the factory published it.
Publishing
1. The admin reviews the draft and clicks Publish.
2. The sign_passport  Edge Function builds the payload in a fixed key order (canonical
JSON): order, factory, period, energy by source, kg CO2e total and per piece, data-
quality score, emission factors used, method version.
3. It computes the SHA-256 hash, signs the hash with GreenThread's Ed25519 private
key (stored as a Supabase secret), and saves both with status published .
4. Any earlier version of the same order becomes superseded  and stays readable, with
the reason for the change.
Verification
The QR code links to /p/{public_slug} , which shows the public fields, the hash and
a Verified or Not verified badge.
The page recomputes the hash from the stored payload and checks the signature
against the public key published at /.well-known/greenthread-key .
Buyers can download the payload JSON and check it themselves with the public key,
without trusting the GreenThread website.
A superseded passport still verifies but shows a banner linking to the latest version.
API endpoints
The web app talks to Next.js routes under /api/v1 ; simple reads can go straight to
Supabase from the client because row-level security already limits them.
Method and path Who Purpose
POST /api/v1/factories Signed-in user Create a factory;
caller becomes
factory_admin
POST /api/v1/factories/{id}/members factory_admin Invite a member with
a role
Method and path Who Purpose
GET, POST /api/v1/factories/{id}/lines factory_admin List or add lines
GET, POST /api/v1/factories/{id}/meters factory_admin List meters or
register one; returns
the gateway token
once
POST /api/v1/factories/{id}/uploads/csv energy_manager Upload meter CSV;
forwards to the
ingestion service
POST /api/v1/factories/{id}/bills energy_manager Upload a bill; returns
extracted fields for
review
GET /api/v1/factories/{id}/emissions?
from&to&group=line,source,day
Factory roles Dashboard data from
emissions_hourly
GET /api/v1/factories/{id}/recommendations Factory roles Ranked fixes
PATCH /api/v1/recommendations/{id} energy_manager Mark done or
rejected, with reason
POST /api/v1/factories/{id}/orders merchandiser Create an order
PUT /api/v1/orders/{id}/allocations merchandiser Set lines and periods;
triggers
allocate_order
POST
/api/v1/orders/{id}/passports/{version}/publish
factory_admin Publish and sign a
draft
POST /api/v1/orders/{id}/share factory_admin Grant or revoke a
buyer org's access
GET /api/v1/orders/{id}/report.pdf and
report.json
Factory roles,
buyer with
access
Buyer report and
DPP-ready export
GET /api/v1/buyer/orders buyer Orders shared with
the buyer's org
GET /p/{public_slug} Anyone Public passport page
and verification
Conventions
JSON bodies validated with Zod; errors return {"error": {"code", "message"}}
with the right HTTP status.
List endpoints are paginated with limit  and cursor .
Every write goes through a route that also writes audit_log .
Rate limit of 60 requests a minute per user on write routes.
Repo, environments and deployment
One GitHub monorepo holds everything, with GitHub Actions running tests and Supabase
migrations on every pull request.
Repo layout
greenthread/
  apps/web/            Next.js app and /api/v1 routes
  services/core/       FastAPI: ingestion + ML (split later)
    ingestion/  ml/  tests/
  supabase/
    migrations/        SQL schema, RLS policies, functions
    functions/         Edge Functions (sign_passport, rollups)
    seed.sql           Demo factory, lines, factors
  scripts/seed_readings.py   90 days of synthetic minute data
  packages/schema/     Shared TypeScript types generated from Postgres
Environments
Environment Database Web Python
service
Use
Local Supabase CLI
(Docker)
next dev uvicorn Daily
development
Preview Supabase branch per
pull request
Vercel
preview
deploy
Shared
staging
container
Review before
merge
Monitoring
Sentry for errors in the web app and the Python service.
Supabase logs and a daily check that every active meter sent data in the last 24 hours;
missing meters raise an alert to the factory admin.
Daily database backups (Supabase), plus a weekly export of passports to Storage.
Secrets (service key, signing key, MQTT credentials) only in Vercel, Supabase and
Railway secret stores, never in the repo.
Build order
The backend is built in the order data flows: schema first, then data in, then calculations,
then the passport and the APIs on top.
Environment Database Web Python
service
Use
Production Supabase project
(Singapore region,
closest to Dhaka)
Vercel
production
Railway or
Render
container
Pilots and
demo
Days Backend work Done when
1 (5
Dec)
Monorepo, Supabase project, CLI, first
migration (factories, members, lines,
meters)
supabase db reset  runs clean
2 Remaining tables, is_member  helper,
all RLS policies, SQL tests for each role
A test user from factory A cannot read
factory B
3 Seed data: demo factory, emission
factors, 90 days of readings built from
the judges' datasets, the 0.62 t
CO2/MWh grid factor, Climate TRACE
benchmark rows, LCA material factors
Dashboard query returns 90 days of
data
4 to 5 FastAPI core: CSV ingestion, gap
filling, bill upload with OCR and review
A CSV and a bill both land with quality
flags
Live MQTT ingestion is built after the submission; the MVP uses seeded and uploaded
data.
Decisions
Days Backend work Done when
6 Emissions roll-up function and
pg_cron job
emissions_hourly  matches a hand-
checked day
7 to 8 ML endpoints: forecast, anomalies,
recommendations; nightly job
5 ranked recommendations for the
demo factory
9 Allocation function with the 100%
check
Two test orders sum correctly with
unallocated output
10 Passport signing Edge Function, public
verify route, key endpoint
Changing one byte of a payload shows
Not verified
11 to 12 Next.js API routes, Zod validation,
audit log, buyer sharing, PDF and
JSON reports
Full demo path works through the API
13 Deploy production, Sentry, backups,
load test with 1 month of minute data
Dashboard query under 1 second
14 (19
Dec)
Fixes, API docs, demo rehearsal Submission
Question Decision
Live sensor data in the demo Not required; uploaded data is enough
Bangladesh grid emission factor 0.62 t CO2 per MWh (0.62 kg per kWh), stored as
one row in emission_factors
Who builds what Claude Code builds all services (Next.js, Supabase,
FastAPI) from this plan
Demo data The judges' data sources (AI4I 2020, NIST, Bosch,
Climate TRACE, open LCA) instead of a pilot
factory
```
