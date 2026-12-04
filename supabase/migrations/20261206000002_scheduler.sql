-- Add-on phase B: peak-load scheduler (OR-Tools CP-SAT in the core service).
--
-- flexible_loads  jobs the factory lets the scheduler move (washing batches,
--                 dryers, boiler runs, compressor top-ups), with their usual start
-- tariffs         entered by the factory from its own electricity tariff
-- schedules       one proposed plan per factory and day; an energy manager
--                 accepts or rejects it. Savings count only once the next day's
--                 readings confirm the lower peak (savings_confirmed).
-- schedule_jobs   planned start and end of each job
--
-- Times of day are local to the factory (factories.timezone).

create type public.schedule_status as enum ('draft', 'accepted', 'rejected');

create table public.flexible_loads (
  id             uuid primary key default gen_random_uuid(),
  factory_id     uuid not null references public.factories (id) on delete cascade,
  line_id        uuid,
  name           text not null check (length(trim(name)) between 1 and 100),
  power_kw       double precision not null check (power_kw > 0 and power_kw <= 10000),
  duration_min   integer not null check (duration_min > 0 and duration_min <= 1440 and duration_min % 15 = 0),
  earliest_start time not null default '00:00',
  deadline       time not null default '24:00',
  usual_start    time not null,
  machine_id     text,                          -- jobs on the same machine never overlap
  can_split      boolean not null default false, -- may run in separate 15-minute blocks
  after_load_id  uuid references public.flexible_loads (id) on delete set null,   -- e.g. washing before drying
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (line_id, factory_id) references public.lines (id, factory_id) on delete set null (line_id),
  check (deadline > earliest_start),
  check (after_load_id is distinct from id)
);
create index flexible_loads_factory_idx on public.flexible_loads (factory_id) where active;

create table public.tariffs (
  id                       uuid primary key default gen_random_uuid(),
  factory_id               uuid not null references public.factories (id) on delete cascade,
  name                     text not null,
  peak_start               time not null default '17:00',
  peak_end                 time not null default '23:00',
  peak_bdt_per_kwh         double precision not null check (peak_bdt_per_kwh >= 0),
  offpeak_bdt_per_kwh      double precision not null check (offpeak_bdt_per_kwh >= 0),
  demand_charge_bdt_per_kw double precision not null default 0 check (demand_charge_bdt_per_kw >= 0),
  valid_from               date not null default current_date,
  active                   boolean not null default true,
  created_at               timestamptz not null default now()
);
create unique index tariffs_one_active on public.tariffs (factory_id) where active;

create table public.schedules (
  id                 uuid primary key default gen_random_uuid(),
  factory_id         uuid not null references public.factories (id) on delete cascade,
  date               date not null,
  status             public.schedule_status not null default 'draft',
  solver_status      text not null,              -- optimal, feasible, infeasible, no_loads
  reason             text,                       -- why the current order was kept, if it was
  tariff_id          uuid references public.tariffs (id) on delete set null,
  forecast_model_id  uuid references public.ml_models (id) on delete set null,
  peak_weight        double precision not null default 1,
  slot_minutes       integer not null default 15,
  peak_kw_before     double precision,
  peak_kw_after      double precision,
  cost_bdt_before    double precision,
  cost_bdt_after     double precision,
  kg_co2e_before     double precision,
  kg_co2e_after      double precision,
  profile            jsonb not null default '{}'::jsonb,   -- base, before and after kW per slot
  decided_by         uuid references auth.users (id),
  decided_at         timestamptz,
  decision_reason    text,
  actual_peak_kw     double precision,
  verified_at        timestamptz,
  savings_confirmed  boolean,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create unique index schedules_one_draft on public.schedules (factory_id, date) where status = 'draft';
create unique index schedules_one_accepted on public.schedules (factory_id, date) where status = 'accepted';
create index schedules_lookup on public.schedules (factory_id, date desc);

create table public.schedule_jobs (
  id            uuid primary key default gen_random_uuid(),
  schedule_id   uuid not null references public.schedules (id) on delete cascade,
  factory_id    uuid not null references public.factories (id) on delete cascade,
  load_id       uuid references public.flexible_loads (id) on delete set null,
  name          text not null,
  power_kw      double precision not null,
  start_at      timestamptz not null,
  end_at        timestamptz not null,
  usual_start_at timestamptz,
  moved         boolean not null default false,
  check (end_at > start_at)
);
create index schedule_jobs_schedule_idx on public.schedule_jobs (schedule_id);

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
-- A plan is decided once: draft -> accepted | rejected, by a person.
create or replace function public.guard_schedule()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if old.status <> 'draft' then
      raise exception 'schedule is already %', old.status using errcode = 'check_violation';
    end if;
    new.decided_by := public.current_actor();
    new.decided_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger schedules_guard before update on public.schedules
  for each row execute function public.guard_schedule();

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
create trigger flexible_loads_touch before update on public.flexible_loads
  for each row execute function public.touch_updated_at();

do $$
declare t text;
begin
  foreach t in array array['flexible_loads', 'tariffs', 'schedules'] loop
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I
                    for each row execute function public.audit_row()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Grants and row-level security
-- ---------------------------------------------------------------------------
alter table public.flexible_loads enable row level security;
alter table public.tariffs enable row level security;
alter table public.schedules enable row level security;
alter table public.schedule_jobs enable row level security;

revoke all on public.flexible_loads, public.tariffs, public.schedules, public.schedule_jobs from anon, authenticated;
grant select, insert, update, delete on public.flexible_loads, public.tariffs to authenticated;
grant select on public.schedules, public.schedule_jobs to authenticated;
grant update (status, decision_reason) on public.schedules to authenticated;
grant all on public.flexible_loads, public.tariffs, public.schedules, public.schedule_jobs to service_role;

create policy "members read flexible loads" on public.flexible_loads for select to authenticated
  using (public.is_member(factory_id));
create policy "energy roles write flexible loads" on public.flexible_loads for all to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager']))
  with check (public.is_member(factory_id, array['factory_admin', 'energy_manager']));

create policy "members read tariffs" on public.tariffs for select to authenticated
  using (public.is_member(factory_id));
create policy "energy roles write tariffs" on public.tariffs for all to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager']))
  with check (public.is_member(factory_id, array['factory_admin', 'energy_manager']));

-- energy roles and auditors see every plan; other members see accepted plans
-- (the line supervisor view)
create policy "roles read schedules" on public.schedules for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager', 'auditor'])
         or (status = 'accepted' and public.is_member(factory_id)));
create policy "energy roles decide schedules" on public.schedules for update to authenticated
  using (status = 'draft' and public.is_member(factory_id, array['factory_admin', 'energy_manager']))
  with check (public.is_member(factory_id, array['factory_admin', 'energy_manager']));

create policy "roles read schedule jobs" on public.schedule_jobs for select to authenticated
  using (exists (select 1 from public.schedules s where s.id = schedule_jobs.schedule_id));
