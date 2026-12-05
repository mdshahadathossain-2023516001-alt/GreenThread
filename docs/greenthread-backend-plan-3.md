# GreenThread Backend Plan 3: Compliance, MCP and AI Cost Controls

> Exported from the PDF the team shared. Text was extracted automatically, so tables are flattened into lines; the PDF is the reference for layout.

```text
GreenThread Backend Plan 3: Compliance,
MCP and AI Cost Controls
Dec 5, 2026  ·  Someone
This is the third backend plan. It closes the gaps between the team's specification and the
first two plans, and it is written for Claude Code to run after those two are built.
Context: plans already built
Reminder for Claude Code: two plans have already been given to you and built in this
repo. Read both before starting, and do not rebuild anything they cover.
What this plan changes in plans 1 and 2
Each change goes in a new migration or a new module; existing tests must still pass.
Order Plan File in the repo What it built
1 GreenThread
Backend Plan
docs/greenthread-
backend-plan.md
Supabase schema and row-
level security, ingestion
(CSV and bill OCR),
emissions roll-up, order
allocation, passport signing
and verification, /api/v1
routes
2 GreenThread
Backend Add-on Plan
docs/greenthread-addon-
plan.md
Pandas features, XGBoost
forecast, AI4I fault model,
OR-Tools scheduler,
LangChain and pgvector
assistant, Tailwind,
Recharts, i18next
3 This plan docs/greenthread-
backend-plan-3.md
Compliance, transparency,
MCP server and AI cost
controls
Decisions carried forward
Demo uses uploaded and simulated data only; no live sensors.
Grid factor: 0.62 t CO2/MWh.
All carbon arithmetic runs in Python or SQL, never in a language model.
Data source updates
GreenThread takes six kinds of data; this section adds what plans 1 and 2 left out.
Area Plans 1 and 2 Plan 3
Passport
approval
factory_admin publishes New compliance_officer  role must
approve before publishing
Number labels Quality flag on readings
only
Every passport value carries source type,
confidence and source reference
Emission
factors
Grid factor 0.62 t
CO2/MWh
Adds IPCC 2006 defaults for natural gas and
diesel
Tariffs Typed in by each factory Seeded from BERC's industrial time-of-use
tariff, editable per factory
Uploads CSV CSV and Excel (.xlsx)
Document
search
Character-based chunks Chunks by section, tagged with source, year
and topic; top 4 only
AI models One model for every task Small model for bills, larger model for
passport explanations
AI access Web app only GreenThread MCP server with six tools
Data Source Change in plan 3
Factory energy Smart-meter kWh per machine
and line; DESCO, DPDC, REB
electricity and Titas gas bills
Simulated demo data shaped on knit
and woven factory load patterns
(below)
Production logs Order ID, batch size, line-hours,
entered by staff or uploaded
Accept .xlsx  as well as CSV, using
the same column-mapping screen
Emission factors to seed
Convert Titas gas (m³) and diesel (litres) to TJ using calorific values stored as their own
rows in a fuel_properties  table, each with a source. Claude Code must check each
value against the cited document before seeding and leave a TODO  if it cannot confirm
one.
BERC tariff seed
New table tariff_templates  (id, name, customer_class, peak_start, peak_end,
peak_rate, offpeak_rate, demand_charge, effective_from, source_url).
Rows are entered from BERC's current published tariff order by a team member;
Claude Code creates the table and an empty seed file with the expected columns,
never guessing rates.
Data Source Change in plan 3
Emission
factors
Grid factor 0.62 t CO2/MWh;
IPCC 2006 defaults for fuels
Add natural gas and diesel factors
with their source
Tariffs BERC industrial time-of-use
tariff
Seed a tariff_templates  table;
factories pick one and can override
Reporting
standards
ESPR and DPP, EU PEF Category
Rules for apparel and footwear,
GHG Protocol
Indexed for RAG (see the knowledge
base section)
Proxy training
data
Judges' datasets plus UCI Steel
and MetroPT-3
No change
Energy source Factor Unit Source
Grid electricity,
Bangladesh
0.62 t CO2 per
MWh
Team decision; record the published
national or UNFCCC source in
source_url
Natural gas (stationary
combustion)
56,100 kg CO2 per
TJ
IPCC 2006 Guidelines, Vol. 2, Table
2.2
Diesel (gas/diesel oil,
stationary)
74,100 kg CO2 per
TJ
IPCC 2006 Guidelines, Vol. 2, Table
2.2
The tariffs  table from plan 2 gains a template_id  column; the scheduler reads the
factory's tariff or its template.
Simulated knit and woven load profiles
scripts/simulate_factory.py  creates two demo factories: one knit composite
(dyeing, washing, boilers heavy) and one woven (sewing and finishing heavy).
Hourly load shapes follow two shifts, Friday off, lunch dips and night base load;
amplitude and noise are scaled from the UCI Steel data.
Faults from MetroPT-3 and AI4I 2020 are injected on known dates, so anomaly
detection can be checked against them.
Every simulated reading is stored with quality simulated , a new value that passports
show clearly.
Transparency, human approval and anti-greenwashing
Every number a buyer sees must say where it came from and how sure GreenThread is,
and no passport reaches a buyer without a person approving it.
Provenance on every value
The passport payload stores each figure as an object, not a bare number:
{"kg_co2e": {"value": 1842.6, "source_type": "measured", "confidence": 0.97,
  "source_ref": "meter:3f2a… 2026-11-01..2026-11-30", "factor_id": "ef-grid-
bd-062"}}
A total's source_type  is the weakest of its parts; an estimated input can never make
a total "measured".
source_type Meaning Shown to buyers as
measured From meter readings Measured
bill From an approved utility bill From bill
estimated Gap filled or allocated by a model AI-estimated, with confidence
simulated Demo data only Simulated (demo)
The passport page shows the share of each type, and buyers can expand any value to
see its source.
Compliance officer approval
New role compliance_officer ; a person can hold it alongside other roles.
Passport status flow: draft  → in_review  → approved  → published  (or rejected
with a reason).
Only a compliance officer can move in_review  to approved ; sign_passport
refuses anything not approved .
Approver ID, time and comment are stored on the passport and in audit_log .
Unrealistic-reduction flags
A function check_plausibility(passport_id)  runs before review and adds flags the
officer must clear:
Thresholds are stored in a plausibility_rules  table so the team can tune them.
Privacy and data ownership
No worker or personal data is collected; staff accounts hold only name, email and role.
Supabase encrypts data at rest and all traffic uses HTTPS; bill files sit in a private
Storage bucket with signed URLs that expire after 10 minutes.
Buyers see only orders shared through buyer_access , and only the fields the factory
ticks in a new share_fields  list.
Check Flag when
Month-on-month drop kWh per piece falls more than 30% with no
accepted recommendation or schedule explaining
it
Peer benchmark kg CO2e per piece is below the 5th percentile of
the Climate TRACE textile benchmark
Data gaps More than 20% of energy is estimated
Factor change The emission factor changed since the last
passport for the same product
Fairness
Bill-only factories get passports with bill  values and a clear note, never a penalty
factor.
Missing data is filled with the factory's own average, not a worst-case value, and
marked estimated .
Knowledge base upgrade
The assistant from plan 2 keeps pgvector and LangChain, but chunks documents by
section, tags each chunk, filters by topic and sends only the top 4 chunks to the model.
Documents
Changes to kb_chunks  (new migration)
Add columns section_title , section_path  (for example "Scope 2 Guidance > 6.1"),
source , year , topic text[] , embedding_model .
Document Topic tags Notes
EU PEF Category Rules for
apparel and footwear
pef, product_footprint,
allocation
Use the latest version the
European Commission
publishes; record its version
and date
EU ESPR regulation and
textile DPP pages
dpp, regulation Already indexed in plan 2; re-
chunk by article
GHG Protocol Corporate,
Scope 2 Guidance, Scope 3
and Product Standards
scope1, scope2, scope3,
product_footprint
Re-chunk by chapter and
section
Bangladesh emission-
factor table
electricity_factor,
fuel_factor
Generated from
emission_factors  and
fuel_properties , so answers
match the calculations
BERC tariff table tariff Generated from
tariff_templates
Add embedding_bge vector(1024)  for the BGE-M3 option, with its own HNSW index;
keep the 1,536-dimension column for text-embedding-3-small .
Update match_chunks  to take a topics  filter and return at most k = 4 .
Chunking and retrieval
1. Split by headings (PDF outline or heading detection), then split any section over 1,500
characters with a 150-character overlap, keeping the section path on every piece.
2. Classify the question's topic with a keyword map first ("grid", "electricity factor" →
electricity_factor), falling back to the small model.
3. Retrieve the top 4 chunks within that topic; if the best similarity is below 0.75, answer
"not found in the knowledge base".
4. Every answer lists the chunk it used: source, year and section path.
Embedding model choice
Set the model with an EMBEDDING_MODEL  environment variable; a script re-embeds all
chunks when it changes.
Prompts and AI cost controls
Language models only read documents and write explanations; they never calculate. Each
task gets its own prompt, the cheapest model that does it well, and a JSON schema for its
output.
Model Dimensions Use when
OpenAI text-embedding-3-
small
1,536 Default; hosted, no setup
BGE-M3 1,024 Bangla questions matter most; run it in the
FastAPI service or a hosted inference
endpoint
Three task prompts ( services/core/prompts/ )
Few-shot bill examples are stored as redacted sample files in prompts/examples/ , with
account numbers masked.
Cost controls
Prompt Model Input Output (JSON
schema)
Rules
bill_extraction Claude
Haiku (or
GPT-4o-
mini)
Bill image or
PDF text,
Bangla or
English
utility,
account_no_last4,
period_start,
period_end, units,
unit, amount_bdt,
confidence
3 few-shot
examples
(DESCO, Titas,
REB); return null
for any field not
visible; never
guess
passport_writer Claude
Sonnet
Passport
payload with
provenance
summary_en,
summary_bn,
points[] each with
text and source_ref
Plain Bangla and
English; every
number must
quote its
source_ref ; no
number that is
not in the
payload
standards_qa Claude
Sonnet
Question plus
top 4 chunks
answer, citations[],
found (true or false)
Answer only
from the
chunks; if they
do not answer it,
set found = false
and say "not
found"
Control How
Model routing Haiku for bill extraction and topic classification;
Sonnet only for passport text and standards
answers
Verifying the output
After bill extraction, Python checks that units times the tariff is within 15% of the
billed amount; if not, the bill goes to human review.
After passport writing, Python checks that every number in the text appears in the
payload; if one does not, the text is rejected and regenerated.
GreenThread MCP server
The MCP server lets AI assistants (Claude and others) use GreenThread through six tools,
with the same permissions as the person signed in. It is a thin layer: every tool calls the
existing services from plans 1 and 2 and adds no new calculation.
Setup
Built with the official Python MCP SDK ( FastMCP ) in services/mcp/ , served over
streamable HTTP at /mcp  alongside the FastAPI service.
Auth: each request carries the user's Supabase access token; the server checks it and
runs every query with that user's session, so row-level security applies.
Control How
Structured outputs JSON schema on every call; responses are
validated with Pydantic and retried once on failure
Prompt caching System prompts, few-shot examples and the
emission-factor table are marked for caching
(Anthropic cache_control )
Context trimming Top 4 chunks, about 1,500 tokens, never whole
documents
Result caching SHA-256 of each bill file is stored in
bills.file_hash ; a matching hash returns the
earlier result without calling a model
Batching A monthly job sends all pending bills through the
Message Batches API
Budget guard ai_usage  table logs tokens and cost per call; calls
stop for a factory that passes its monthly limit
No tool can delete anything; write tools create drafts only.
Tools
Tool Input Output Access Writes?
extract_bill file (PDF or
image,
Bangla or
English)
utility, period,
units, cost,
confidence
energy_manager Creates a bill
draft for
review
calculate_emissions factory_id,
month
t CO2e by
source, with
factor IDs and
source links
Any factory role No
detect_anomalies line_id,
optional
date range
Alerts with
type,
evidence and
confidence
Any factory role No
suggest_schedule factory_id,
date
Load moves
that keep
shipment
deadlines,
with before
and after
peak and cost
energy_manager Creates a
draft
schedule
generate_passport order_id Draft
passport ID
and summary
merchandiser Creates a
draft; needs
compliance
officer
approval
verify_passport passport_id
or
public_slug
valid (true or
false), hash,
signer,
published_at
Public (buyers) No
Least privilege
Read-only tools are open to any authenticated factory user; verify_passport  is also
open without login.
Tools that write produce drafts in draft  or in_review  status; nothing reaches a
buyer without the approval flow.
A tool called for a factory the user does not belong to returns "not permitted" and is
logged.
Logging
New table mcp_tool_calls  (id, user_id, factory_id, tool, input_hash, status, duration_ms,
created_at). Inputs are stored as a hash, not raw content, so bills and data are not copied
into logs. The audit view in the web app lists these calls next to audit_log .
Tests
Each tool returns the same numbers as the matching /api/v1  route.
A buyer token calling calculate_emissions  is refused; verify_passport  works
without a token.
generate_passport  never produces a published  passport.
Rules for development MCP tools
Claude Code may use the Supabase, Vercel and GitHub MCP connectors while building,
under these rules.
Connector Allowed Not allowed
Supabase list_tables , apply_migration ,
execute_sql  on the development
project only
Any call to the production project;
execute_sql  that drops tables or
deletes data outside a migration
Vercel Deploy previews, read
get_runtime_logs  and build logs
Promoting to production without
the team's approval; changing
environment variables
GitHub Create branches and pull requests,
read issues
Pushing to main , merging pull
requests, deleting branches
Every schema change goes through a migration file committed to the repo, even
when applied with the Supabase connector.
Production keys are never given to Claude Code; the development project uses only
simulated and public data.
Each pull request description lists the plan section it implements.
Build order, checklist and prompt
Build in five phases, F to J, continuing from the add-on plan's phases A to E.
Checklist
Phase Work Depends on
F Data updates: Excel upload, fuel_properties ,
IPCC factors, tariff_templates , knit and woven
simulator
Plan 1 ingestion
G Provenance objects in passports,
compliance_officer  role, approval flow,
plausibility checks, share_fields
Phase F
H Knowledge base re-chunking, topic tags, top-4
retrieval, BGE-M3 option
Plan 2 assistant
I Three prompts, model routing, JSON schemas,
prompt and result caching, batching, ai_usage
budget
Phases G and H
J GreenThread MCP server, six tools,
mcp_tool_calls  logging
Phases F to I
All tests from plans 1 and 2 still pass.
No passport can be signed without compliance officer approval.
Every value in a passport payload has source_type, confidence and source_ref.
A simulated 40% drop in kWh per piece raises a plausibility flag.
The same bill uploaded twice calls the model once.
A standards question with no matching chunk returns "not found".
Every number in passport text matches the payload.
Prompt to give Claude Code
You have already built two plans in this repo:
1. docs/greenthread-backend-plan.md (base backend)
2. docs/greenthread-addon-plan.md (add-on frameworks, phases A to E)
Do not rebuild them. Now read docs/greenthread-backend-plan-3.md and
implement
phases F to J in order. Before each phase, list the files you will create or
change. After each phase, run all tests (old and new), fix failures, and
summarise what changed. Change existing tables only through new migrations.
Use the Supabase MCP connector on the development project only.
Export this doc as Markdown and save it as docs/greenthread-backend-plan-3.md
before running the prompt.
Each MCP tool respects roles, and no MCP tool can delete or publish.
No BERC rate, calorific value or emission factor is seeded without a source.
```
