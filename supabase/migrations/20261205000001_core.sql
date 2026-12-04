-- GreenThread core schema: tenants, members, lines, meters.
-- Every table that holds factory data carries factory_id; RLS filters on it.
-- All IDs are UUIDs and all times are timestamptz stored in UTC.

create extension if not exists pgcrypto with schema extensions;

-- TimescaleDB is optional: Supabase deprecated it on Postgres 17 projects.
-- When available, readings becomes a hypertable (see next migration).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'timescaledb') then
    execute 'create extension if not exists timescaledb';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.member_role as enum ('factory_admin', 'energy_manager', 'merchandiser', 'auditor');
create type public.line_type as enum ('cutting', 'sewing', 'washing', 'finishing', 'utility');
create type public.energy_source as enum ('grid_electricity', 'diesel', 'natural_gas', 'lpg', 'solar', 'steam');
create type public.reading_quality as enum ('raw', 'filled', 'estimated');

-- ---------------------------------------------------------------------------
-- Tenants
-- ---------------------------------------------------------------------------
create table public.factories (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(name) between 1 and 200),
  country     text not null default 'BD' check (country ~ '^[A-Z]{2}$'),
  city        text,
  mib_id      text,                                   -- Open Supply Hub / MiB identifier
  timezone    text not null default 'Asia/Dhaka',
  settings    jsonb not null default '{}'::jsonb,     -- e.g. tariff_bdt_per_kwh, disabled anomaly rules
  created_at  timestamptz not null default now()
);

create table public.factory_members (
  user_id     uuid not null references auth.users (id) on delete cascade,
  factory_id  uuid not null references public.factories (id) on delete cascade,
  role        public.member_role not null,
  valid_from  timestamptz not null default now(),
  valid_until timestamptz,                            -- auditors get a fixed window
  invited_by  uuid references auth.users (id),
  created_at  timestamptz not null default now(),
  primary key (user_id, factory_id),
  check (valid_until is null or valid_until > valid_from)
);
create index factory_members_factory_idx on public.factory_members (factory_id);

-- Invites for people who have not signed up yet; claimed by a trigger on auth.users.
create table public.factory_invites (
  id          uuid primary key default gen_random_uuid(),
  factory_id  uuid not null references public.factories (id) on delete cascade,
  email       text not null check (email = lower(email)),
  role        public.member_role not null,
  valid_until timestamptz,
  invited_by  uuid references auth.users (id),
  created_at  timestamptz not null default now(),
  accepted_at timestamptz,
  unique (factory_id, email)
);

-- ---------------------------------------------------------------------------
-- Lines and meters
-- ---------------------------------------------------------------------------
create table public.lines (
  id          uuid primary key default gen_random_uuid(),
  factory_id  uuid not null references public.factories (id) on delete cascade,
  name        text not null,
  type        public.line_type not null,
  created_at  timestamptz not null default now(),
  unique (factory_id, name),
  unique (id, factory_id)                              -- target for composite FKs
);

create table public.meters (
  id            uuid primary key default gen_random_uuid(),
  factory_id    uuid not null references public.factories (id) on delete cascade,
  line_id       uuid,                                  -- null = whole factory / shared load
  name          text not null,
  energy_source public.energy_source not null,
  unit          text not null check (unit in ('kWh', 'm3', 'L', 'kg')),
  device_id     text,
  active        boolean not null default true,
  -- sanity bound for one reading interval (1 minute); ingestion rejects values above it
  max_per_minute double precision not null default 1000 check (max_per_minute > 0),
  created_at    timestamptz not null default now(),
  unique (id, factory_id),
  foreign key (line_id, factory_id) references public.lines (id, factory_id) on delete set null (line_id)
);
create index meters_factory_idx on public.meters (factory_id);

-- Gateway tokens are stored hashed (SHA-256), never readable by clients.
create table public.gateway_tokens (
  id          uuid primary key default gen_random_uuid(),
  meter_id    uuid not null references public.meters (id) on delete cascade,
  factory_id  uuid not null references public.factories (id) on delete cascade,
  token_hash  text not null unique,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);
create index gateway_tokens_meter_idx on public.gateway_tokens (meter_id);
