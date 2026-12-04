-- Readings, bills, production, factors, emissions, ML outputs, orders, passports, audit.

-- ---------------------------------------------------------------------------
-- Readings: one row per meter per minute. value = energy used in the minute
-- starting at ts, in the meter's unit.
-- ---------------------------------------------------------------------------
create table public.readings (
  meter_id    uuid not null references public.meters (id) on delete cascade,
  ts          timestamptz not null,
  value       double precision not null check (value >= 0),
  quality     public.reading_quality not null default 'raw',
  ingested_at timestamptz not null default now(),
  primary key (meter_id, ts)
);

do $$
begin
  if exists (select 1 from pg_extension where extname = 'timescaledb') then
    perform create_hypertable('public.readings', 'ts', chunk_time_interval => interval '7 days');
  else
    create index readings_ts_brin on public.readings using brin (ts);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Bills (DESCO, DPDC, REB, Titas ...) and their OCR/LLM extraction
-- ---------------------------------------------------------------------------
create type public.bill_status as enum ('pending_review', 'approved', 'rejected');

create table public.bills (
  id                    uuid primary key default gen_random_uuid(),
  factory_id            uuid not null references public.factories (id) on delete cascade,
  provider              text,
  period_start          date,
  period_end            date,
  energy_source         public.energy_source,
  quantity              numeric check (quantity is null or quantity >= 0),
  unit                  text,
  cost_bdt              numeric check (cost_bdt is null or cost_bdt >= 0),
  file_path             text,
  extraction_confidence numeric check (extraction_confidence between 0 and 1),
  extracted             jsonb not null default '{}'::jsonb,   -- raw extractor output
  status                public.bill_status not null default 'pending_review',
  uploaded_by           uuid references auth.users (id),
  reviewed_by           uuid references auth.users (id),
  reviewed_at           timestamptz,
  created_at            timestamptz not null default now(),
  check (period_end is null or period_start is null or period_end >= period_start),
  -- an approved bill must be complete
  check (status <> 'approved' or (period_start is not null and period_end is not null
        and energy_source is not null and quantity is not null and unit is not null))
);
create index bills_factory_idx on public.bills (factory_id, period_start);

-- ---------------------------------------------------------------------------
-- Production per line and shift
-- ---------------------------------------------------------------------------
create table public.production_logs (
  id            uuid primary key default gen_random_uuid(),
  factory_id    uuid not null,
  line_id       uuid not null,
  date          date not null,                          -- factory-local date
  shift         text not null default 'A' check (shift in ('A', 'B', 'C')),
  pieces        integer not null default 0 check (pieces >= 0),
  machine_hours numeric not null default 0 check (machine_hours >= 0),
  created_by    uuid references auth.users (id),
  created_at    timestamptz not null default now(),
  unique (line_id, date, shift),
  foreign key (line_id, factory_id) references public.lines (id, factory_id) on delete cascade
);
create index production_logs_factory_date_idx on public.production_logs (factory_id, date);

-- ---------------------------------------------------------------------------
-- Reference data: emission factors (versioned), materials, benchmarks
-- ---------------------------------------------------------------------------
create table public.emission_factors (
  id               uuid primary key default gen_random_uuid(),
  country          text not null,
  energy_source    public.energy_source not null,
  kg_co2e_per_unit numeric not null check (kg_co2e_per_unit >= 0),
  unit             text not null,
  year             integer not null,
  valid_from       date not null,
  source_name      text not null,
  source_url       text,
  created_at       timestamptz not null default now(),
  unique (country, energy_source, unit, valid_from)
);

create table public.material_factors (
  id              uuid primary key default gen_random_uuid(),
  material        text not null,
  stage           text not null,                       -- e.g. fibre, yarn, fabric
  kg_co2e_per_kg  numeric not null check (kg_co2e_per_kg >= 0),
  source_name     text not null,
  source_url      text,
  created_at      timestamptz not null default now(),
  unique (material, stage, source_name)
);

create table public.benchmarks (
  id          uuid primary key default gen_random_uuid(),
  country     text not null,
  sector      text not null,
  metric      text not null,                            -- e.g. kg_co2e_per_piece, kwh_per_piece
  value       numeric not null,
  year        integer not null,
  source_name text not null,
  source_url  text,
  notes       text,
  created_at  timestamptz not null default now(),
  unique (country, sector, metric, year, source_name)
);

-- ---------------------------------------------------------------------------
-- Emissions roll-up the dashboard reads
-- basis: 'meter' rows come from readings, 'bill' rows from approved bills.
-- ---------------------------------------------------------------------------
create table public.emissions_hourly (
  factory_id       uuid not null references public.factories (id) on delete cascade,
  line_id          uuid references public.lines (id) on delete cascade,  -- null = shared / whole factory
  hour             timestamptz not null,
  energy_source    public.energy_source not null,
  basis            text not null default 'meter' check (basis in ('meter', 'bill')),
  unit             text not null,
  energy           double precision not null,
  energy_raw       double precision not null default 0,
  energy_filled    double precision not null default 0,
  energy_estimated double precision not null default 0,
  kg_co2e          double precision,                     -- null when no factor exists
  factor_id        uuid references public.emission_factors (id),
  computed_at      timestamptz not null default now(),
  constraint emissions_hourly_key unique nulls not distinct (factory_id, line_id, hour, energy_source, basis)
);
create index emissions_hourly_factory_hour_idx on public.emissions_hourly (factory_id, hour);
create index emissions_hourly_line_hour_idx on public.emissions_hourly (line_id, hour);

-- ---------------------------------------------------------------------------
-- ML outputs
-- ---------------------------------------------------------------------------
create table public.ml_models (
  id           uuid primary key default gen_random_uuid(),
  factory_id   uuid references public.factories (id) on delete cascade,   -- null = global model
  kind         text not null check (kind in ('forecast', 'anomaly')),
  version      text not null,
  algorithm    text not null,
  trained_from timestamptz,
  trained_to   timestamptz,
  test_error   double precision,                       -- MAPE for forecasts
  metrics      jsonb not null default '{}'::jsonb,
  file_path    text,
  created_at   timestamptz not null default now()
);
create index ml_models_lookup_idx on public.ml_models (kind, factory_id, created_at desc);

create table public.forecasts (
  factory_id   uuid not null references public.factories (id) on delete cascade,
  line_id      uuid references public.lines (id) on delete cascade,
  hour         timestamptz not null,
  kwh_forecast double precision not null,
  kwh_lower    double precision,
  kwh_upper    double precision,
  model_id     uuid references public.ml_models (id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint forecasts_key unique nulls not distinct (factory_id, line_id, hour)
);

create table public.anomalies (
  id          uuid primary key default gen_random_uuid(),
  factory_id  uuid not null references public.factories (id) on delete cascade,
  line_id     uuid references public.lines (id) on delete cascade,
  meter_id    uuid references public.meters (id) on delete cascade,
  kind        text not null,                           -- night_load, idle_compressor, load_per_piece_spike, isolation_forest
  start_ts    timestamptz not null,
  end_ts      timestamptz not null,
  score       double precision,
  excess_kwh  double precision,
  evidence    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  unique nulls not distinct (factory_id, line_id, kind, start_ts)
);

create type public.recommendation_status as enum ('open', 'done', 'rejected');

create table public.recommendations (
  id              uuid primary key default gen_random_uuid(),
  factory_id      uuid not null references public.factories (id) on delete cascade,
  line_id         uuid references public.lines (id) on delete cascade,
  type            text not null,                       -- rule id, e.g. compressed_air_leak
  title           text not null,
  description     text,
  saving_kwh      double precision,
  saving_bdt      double precision,
  saving_kg_co2e  double precision,
  payback_months  double precision,
  confidence      double precision check (confidence between 0 and 1),
  score           double precision,
  rank            integer,
  status          public.recommendation_status not null default 'open',
  status_reason   text,
  status_changed_by uuid references auth.users (id),
  status_changed_at timestamptz,
  evidence        jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index recommendations_factory_idx on public.recommendations (factory_id, status, rank);
create unique index recommendations_open_unique
  on public.recommendations (factory_id, type, coalesce(line_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'open';

-- ---------------------------------------------------------------------------
-- Buyers, orders, allocations, passports
-- ---------------------------------------------------------------------------
create table public.buyer_orgs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  country     text,
  created_by  uuid references auth.users (id),
  created_at  timestamptz not null default now()
);

create table public.buyer_org_members (
  user_id      uuid not null references auth.users (id) on delete cascade,
  buyer_org_id uuid not null references public.buyer_orgs (id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (user_id, buyer_org_id)
);

create table public.orders (
  id           uuid primary key default gen_random_uuid(),
  factory_id   uuid not null references public.factories (id) on delete cascade,
  buyer_org_id uuid references public.buyer_orgs (id),
  po_number    text not null,
  product      text not null,
  pieces       integer not null check (pieces > 0),
  start_date   date not null,
  end_date     date not null,
  created_by   uuid references auth.users (id),
  created_at   timestamptz not null default now(),
  unique (factory_id, po_number),
  unique (id, factory_id),
  check (end_date >= start_date)
);

create table public.order_allocations (
  id            uuid primary key default gen_random_uuid(),
  order_id      uuid not null,
  factory_id    uuid not null,
  line_id       uuid not null,
  period_start  timestamptz not null,
  period_end    timestamptz not null,
  machine_hours numeric not null check (machine_hours > 0),
  created_at    timestamptz not null default now(),
  check (period_end > period_start),
  foreign key (order_id, factory_id) references public.orders (id, factory_id) on delete cascade,
  foreign key (line_id, factory_id) references public.lines (id, factory_id) on delete cascade
);
create index order_allocations_order_idx on public.order_allocations (order_id);
create index order_allocations_line_idx on public.order_allocations (line_id, period_start);

create type public.passport_status as enum ('draft', 'published', 'superseded');

create table public.passports (
  id                uuid primary key default gen_random_uuid(),
  order_id          uuid not null,
  factory_id        uuid not null,
  version           integer not null check (version > 0),
  status            public.passport_status not null default 'draft',
  payload           jsonb not null,
  sha256            text check (sha256 ~ '^[0-9a-f]{64}$'),
  signature         text,                                -- base64url Ed25519 signature of the SHA-256 digest
  key_id            text,
  public_slug       text unique,
  published_at      timestamptz,
  published_by      uuid references auth.users (id),
  superseded_at     timestamptz,
  superseded_reason text,
  superseded_by     uuid references public.passports (id),
  created_by        uuid references auth.users (id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (order_id, version),
  foreign key (order_id, factory_id) references public.orders (id, factory_id) on delete cascade,
  check (status = 'draft' or (sha256 is not null and signature is not null and key_id is not null
         and public_slug is not null and published_at is not null))
);
-- at most one draft and one published passport per order
create unique index passports_one_draft on public.passports (order_id) where status = 'draft';
create unique index passports_one_published on public.passports (order_id) where status = 'published';

create table public.buyer_access (
  id           uuid primary key default gen_random_uuid(),
  buyer_org_id uuid not null references public.buyer_orgs (id) on delete cascade,
  order_id     uuid not null,
  factory_id   uuid not null,
  granted_by   uuid references auth.users (id),
  granted_at   timestamptz not null default now(),
  revoked_at   timestamptz,
  revoked_by   uuid references auth.users (id),
  foreign key (order_id, factory_id) references public.orders (id, factory_id) on delete cascade
);
create unique index buyer_access_active on public.buyer_access (buyer_org_id, order_id) where revoked_at is null;

-- Public keys used to sign passports (private keys live only in secret stores).
create table public.signing_keys (
  key_id      text primary key,
  algorithm   text not null default 'Ed25519',
  public_key  text not null,                          -- base64url raw 32-byte key
  created_at  timestamptz not null default now(),
  retired_at  timestamptz
);

-- ---------------------------------------------------------------------------
-- Operations: ingestion runs, alerts, audit log, rate limits, settings
-- ---------------------------------------------------------------------------
create table public.ingestion_runs (
  id            uuid primary key default gen_random_uuid(),
  factory_id    uuid not null references public.factories (id) on delete cascade,
  kind          text not null check (kind in ('csv', 'mqtt', 'http', 'seed', 'bill')),
  file_path     text,
  rows_total    integer not null default 0,
  rows_accepted integer not null default 0,
  rows_rejected integer not null default 0,
  errors        jsonb not null default '[]'::jsonb,
  created_by    uuid references auth.users (id),
  created_at    timestamptz not null default now()
);

create table public.alerts (
  id          uuid primary key default gen_random_uuid(),
  factory_id  uuid not null references public.factories (id) on delete cascade,
  kind        text not null,
  meter_id    uuid references public.meters (id) on delete cascade,
  message     text not null,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index alerts_open_unique on public.alerts (factory_id, kind, meter_id) where resolved_at is null;

create table public.audit_log (
  id          bigint generated always as identity primary key,
  factory_id  uuid,
  actor_id    uuid,
  action      text not null,                           -- insert | update | delete | custom verb
  entity      text not null,
  entity_id   text,
  at          timestamptz not null default now(),
  diff        jsonb not null default '{}'::jsonb
);
create index audit_log_factory_at_idx on public.audit_log (factory_id, at desc);

create table public.rate_limits (
  key          text not null,
  window_start timestamptz not null,
  count        integer not null default 0,
  primary key (key, window_start)
);

-- Service-only key/value settings (e.g. ML service URL for pg_cron).
create table public.app_settings (
  key   text primary key,
  value text not null
);
