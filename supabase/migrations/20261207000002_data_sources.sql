-- Plan 3, phase F: data source updates.
--   * simulated readings get their own share in emissions_hourly
--   * fuel_properties (calorific values, densities) and verified flags on factors:
--     nothing is used as confirmed unless a person checked it against its source
--   * tariff_templates (BERC time-of-use tariffs, entered by the team) that
--     factories pick and can override; effective_tariffs is what the scheduler reads
--   * production_logs.order_id, machine_readings, simulated_events (ground truth)

-- ---------------------------------------------------------------------------
-- Simulated energy
-- ---------------------------------------------------------------------------
alter table public.emissions_hourly add column energy_simulated double precision not null default 0;

create or replace function public.rollup_hourly(p_from timestamptz, p_to timestamptz, p_factory uuid default null)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_from timestamptz := date_trunc('hour', p_from);
  v_to   timestamptz := case when p_to = date_trunc('hour', p_to) then p_to
                             else date_trunc('hour', p_to) + interval '1 hour' end;
  n integer;
begin
  if v_to <= v_from then
    return 0;
  end if;

  delete from public.emissions_hourly e
   where e.basis = 'meter' and e.hour >= v_from and e.hour < v_to
     and (p_factory is null or e.factory_id = p_factory);

  insert into public.emissions_hourly
    (factory_id, line_id, hour, energy_source, basis, unit, energy,
     energy_raw, energy_filled, energy_estimated, energy_simulated, kg_co2e, factor_id)
  select a.factory_id, a.line_id, a.hour, a.energy_source, 'meter', a.unit, a.energy,
         a.e_raw, a.e_filled, a.e_est, a.e_sim, a.energy * f.kg_co2e_per_unit, f.id
    from (
      select m.factory_id, m.line_id, date_trunc('hour', r.ts) as hour, m.energy_source, m.unit,
             sum(r.value) as energy,
             coalesce(sum(r.value) filter (where r.quality::text = 'raw'), 0)       as e_raw,
             coalesce(sum(r.value) filter (where r.quality::text = 'filled'), 0)    as e_filled,
             coalesce(sum(r.value) filter (where r.quality::text = 'estimated'), 0) as e_est,
             coalesce(sum(r.value) filter (where r.quality::text = 'simulated'), 0) as e_sim
        from public.readings r
        join public.meters m on m.id = r.meter_id
       where r.ts >= v_from and r.ts < v_to
         and (p_factory is null or m.factory_id = p_factory)
       group by m.factory_id, m.line_id, date_trunc('hour', r.ts), m.energy_source, m.unit
    ) a
    join public.factories fa on fa.id = a.factory_id
    left join lateral public.factor_for(fa.country, a.energy_source, a.unit,
                                        (a.hour at time zone fa.timezone)::date) f on f.id is not null;

  get diagnostics n = row_count;
  return n;
end;
$$;

-- The dashboard summary also reports the simulated and bill shares.
drop function if exists public.emissions_summary(uuid, timestamptz, timestamptz, text[]);
create function public.emissions_summary(p_factory uuid, p_from timestamptz, p_to timestamptz,
                                         p_group text[] default array['day'])
returns table (
  bucket_start timestamptz, line_id uuid, line_name text, energy_source public.energy_source, unit text,
  energy double precision, kg_co2e double precision,
  metered_share double precision, filled_share double precision, estimated_share double precision,
  simulated_share double precision, bill_share double precision
)
language sql stable security invoker set search_path = ''
as $$
  select
    case when 'hour' = any (p_group) then e.hour
         when 'day' = any (p_group) then (date_trunc('day', e.hour at time zone f.timezone)) at time zone f.timezone
         when 'month' = any (p_group) then (date_trunc('month', e.hour at time zone f.timezone)) at time zone f.timezone
    end as bucket_start,
    case when 'line' = any (p_group) then e.line_id end as line_id,
    case when 'line' = any (p_group) then coalesce(l.name, 'Shared / whole factory') end as line_name,
    case when 'source' = any (p_group) then e.energy_source end as energy_source,
    case when 'source' = any (p_group) then e.unit end as unit,
    case when 'source' = any (p_group) then sum(e.energy) end as energy,
    sum(e.kg_co2e) as kg_co2e,
    sum(e.energy_raw) / nullif(sum(e.energy), 0),
    sum(e.energy_filled) / nullif(sum(e.energy), 0),
    sum(e.energy_estimated) / nullif(sum(e.energy), 0),
    sum(e.energy_simulated) / nullif(sum(e.energy), 0),
    sum(e.energy) filter (where e.basis = 'bill') / nullif(sum(e.energy), 0)
  from public.emissions_hourly e
  join public.factories f on f.id = e.factory_id
  left join public.lines l on l.id = e.line_id
  where e.factory_id = p_factory and e.hour >= p_from and e.hour < p_to
  group by 1, 2, 3, 4, 5
  order by 1 nulls first, 3 nulls first, 4 nulls first;
$$;
revoke execute on function public.emissions_summary from public, anon;
grant execute on function public.emissions_summary to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Emission factors: verified flag and notes (DDL, not a row update, so the
-- append-only rule on factor rows still holds). Unverified factors are used in
-- calculations but flagged on passports and to the compliance officer.
-- ---------------------------------------------------------------------------
alter table public.emission_factors add column verified boolean not null default false;
alter table public.emission_factors add column notes text;

create table public.fuel_properties (
  id          uuid primary key default gen_random_uuid(),
  fuel        public.energy_source not null,
  property    text not null check (property in ('ncv', 'density', 'volumetric_ncv')),
  value       numeric check (value > 0),          -- null until a person enters a confirmed value
  unit        text not null,                       -- ncv: TJ/Gg; density: kg/m3 or kg/L; volumetric_ncv: TJ/m3 or TJ/L
  source_name text not null,
  source_url  text,
  verified    boolean not null default false,      -- checked against the cited document by a person
  todo        text,                                -- what is still needed before it can be verified
  valid_from  date not null default '2020-01-01',
  created_at  timestamptz not null default now(),
  unique (fuel, property, valid_from)
);
alter table public.fuel_properties enable row level security;
grant select on public.fuel_properties to anon, authenticated;
grant all on public.fuel_properties to service_role;
create policy "anyone reads fuel properties" on public.fuel_properties for select to anon, authenticated using (true);

-- Per-unit factors (kg CO2 per m3 or L) from an IPCC per-TJ factor and the fuel's
-- calorific value and density. Inserts a new factor version only when every input
-- is present; the result is verified only when every input is verified.
create or replace function public.derive_fuel_factor(p_country text, p_fuel public.energy_source, p_unit text,
                                                     p_valid_from date default current_date)
returns public.emission_factors
language plpgsql security definer set search_path = ''
as $$
declare
  tj public.emission_factors;
  ncv public.fuel_properties;
  dens public.fuel_properties;
  per_unit numeric;
  r public.emission_factors;
begin
  select * into tj from public.emission_factors
   where energy_source = p_fuel and unit = 'TJ' and country in (p_country, 'GLOBAL')
   order by (country = p_country) desc, valid_from desc limit 1;
  select * into ncv from public.fuel_properties where fuel = p_fuel and property = 'ncv' order by valid_from desc limit 1;
  select * into dens from public.fuel_properties where fuel = p_fuel and property = 'density' order by valid_from desc limit 1;
  if tj.id is null or ncv.value is null or dens.value is null then
    raise exception 'cannot derive % per %: missing % ', p_fuel, p_unit,
      concat_ws(', ', case when tj.id is null then 'per-TJ factor' end, case when ncv.value is null then 'calorific value' end,
                case when dens.value is null then 'density' end) using errcode = 'check_violation';
  end if;
  -- kg CO2/unit = kg CO2/TJ x TJ/Gg x Gg/kg x kg/unit   (1 Gg = 1e6 kg)
  per_unit := tj.kg_co2e_per_unit * ncv.value / 1e6 * dens.value;
  insert into public.emission_factors (country, energy_source, kg_co2e_per_unit, unit, year, valid_from,
                                       source_name, source_url, verified, notes)
  values (p_country, p_fuel, round(per_unit, 6), p_unit, extract(year from p_valid_from)::int, p_valid_from,
          format('%s x NCV %s %s (%s) x density %s %s (%s)', tj.source_name, ncv.value, ncv.unit, ncv.source_name,
                 dens.value, dens.unit, dens.source_name),
          tj.source_url, tj.verified and ncv.verified and dens.verified,
          'derived by derive_fuel_factor()')
  returning * into r;
  return r;
end;
$$;
revoke execute on function public.derive_fuel_factor from public, anon, authenticated;
grant execute on function public.derive_fuel_factor to service_role;

-- ---------------------------------------------------------------------------
-- Tariff templates (BERC time-of-use), picked per factory with overrides
-- ---------------------------------------------------------------------------
create table public.tariff_templates (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  customer_class  text not null,
  peak_start      time not null,
  peak_end        time not null,
  peak_rate       numeric not null check (peak_rate >= 0),       -- BDT/kWh
  offpeak_rate    numeric not null check (offpeak_rate >= 0),    -- BDT/kWh
  demand_charge   numeric not null default 0 check (demand_charge >= 0),   -- BDT/kW/month
  effective_from  date not null,
  source_url      text not null,                                 -- the BERC tariff order the row was entered from
  entered_by      text,
  created_at      timestamptz not null default now(),
  unique (customer_class, effective_from)
);
alter table public.tariff_templates enable row level security;
grant select on public.tariff_templates to authenticated;
grant all on public.tariff_templates to service_role;
create policy "signed-in users read tariff templates" on public.tariff_templates for select to authenticated using (true);

alter table public.tariffs add column template_id uuid references public.tariff_templates (id) on delete set null;
alter table public.tariffs alter column peak_bdt_per_kwh drop not null;
alter table public.tariffs alter column offpeak_bdt_per_kwh drop not null;
alter table public.tariffs alter column demand_charge_bdt_per_kw drop not null;
alter table public.tariffs alter column peak_start drop not null;
alter table public.tariffs alter column peak_end drop not null;
alter table public.tariffs add constraint tariffs_rates_or_template check (
  template_id is not null or (peak_bdt_per_kwh is not null and offpeak_bdt_per_kwh is not null
                              and peak_start is not null and peak_end is not null));

-- The factory's own value where set, else the template's. (Existing columns keep
-- their defaults for factories without a template; picking a template sends
-- explicit nulls for the fields the factory does not override.)
create view public.effective_tariffs with (security_invoker = true) as
select t.id, t.factory_id, t.name, t.active, t.template_id, tt.name as template_name, tt.source_url as template_source_url,
       coalesce(t.peak_start, tt.peak_start) as peak_start,
       coalesce(t.peak_end, tt.peak_end) as peak_end,
       coalesce(t.peak_bdt_per_kwh, tt.peak_rate) as peak_bdt_per_kwh,
       coalesce(t.offpeak_bdt_per_kwh, tt.offpeak_rate) as offpeak_bdt_per_kwh,
       coalesce(t.demand_charge_bdt_per_kw, tt.demand_charge, 0) as demand_charge_bdt_per_kw,
       t.valid_from,
       -- the factory's own overrides (null = the template's value applies)
       t.peak_start as own_peak_start, t.peak_end as own_peak_end, t.peak_bdt_per_kwh as own_peak_bdt_per_kwh,
       t.offpeak_bdt_per_kwh as own_offpeak_bdt_per_kwh, t.demand_charge_bdt_per_kw as own_demand_charge_bdt_per_kw
  from public.tariffs t
  left join public.tariff_templates tt on tt.id = t.template_id;
grant select on public.effective_tariffs to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Production logs carry the order they ran; machine condition readings
-- (AI4I-style) for the fault classifier; ground truth for simulated faults
-- ---------------------------------------------------------------------------
alter table public.production_logs add column order_id uuid references public.orders (id) on delete set null;
create index production_logs_order_idx on public.production_logs (order_id) where order_id is not null;

create table public.machine_readings (
  meter_id        uuid not null references public.meters (id) on delete cascade,
  factory_id      uuid not null references public.factories (id) on delete cascade,
  ts              timestamptz not null,
  type            text not null default 'M' check (type in ('L', 'M', 'H')),
  air_temp_k      double precision not null,
  process_temp_k  double precision not null,
  rpm             double precision not null,
  torque_nm       double precision not null,
  tool_wear_min   double precision not null,
  quality         public.reading_quality not null default 'raw',
  primary key (meter_id, ts)
);
alter table public.machine_readings enable row level security;
grant select on public.machine_readings to authenticated;
grant all on public.machine_readings to service_role;
create policy "energy roles read machine readings" on public.machine_readings for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager', 'auditor']));

create table public.simulated_events (
  id          uuid primary key default gen_random_uuid(),
  factory_id  uuid not null references public.factories (id) on delete cascade,
  line_id     uuid references public.lines (id) on delete cascade,
  meter_id    uuid references public.meters (id) on delete cascade,
  kind        text not null,          -- compressor_air_leak (MetroPT-3), machine_failure (AI4I 2020), ...
  source      text not null,          -- dataset the fault pattern comes from
  start_ts    timestamptz not null,
  end_ts      timestamptz not null,
  details     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
alter table public.simulated_events enable row level security;
grant select on public.simulated_events to authenticated;
grant all on public.simulated_events to service_role;
create policy "members read simulated events" on public.simulated_events for select to authenticated
  using (public.is_member(factory_id));
