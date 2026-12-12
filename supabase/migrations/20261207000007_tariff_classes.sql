-- BERC retail tariff classes (LT/MT/HT/EHT) on tariff_templates, and the factory
-- facts the bill and the scheduler need to price them: sanctioned load, tariff
-- class and whether the factory is billed time-of-use or flat.
--
-- Demand charge (BDT per kW per month) depends on the class:
--   sanctioned_load                          sanctioned_load_kw x rate (LT, MT): moving load never changes it
--   max_of_recorded_and_80pct_sanctioned     max(recorded peak kW, 0.8 x sanctioned_load_kw) x rate (HT, EHT)

alter table public.tariff_templates add column class_code text;
alter table public.tariff_templates add column voltage_level text;
alter table public.tariff_templates add column min_load_kw numeric check (min_load_kw is null or min_load_kw >= 0);
alter table public.tariff_templates add column max_load_kw numeric check (max_load_kw is null or max_load_kw >= 0);
alter table public.tariff_templates add column flat_rate numeric check (flat_rate is null or flat_rate >= 0);          -- BDT/kWh
alter table public.tariff_templates add column demand_basis text not null default 'sanctioned_load'
  check (demand_basis in ('sanctioned_load', 'max_of_recorded_and_80pct_sanctioned'));
alter table public.tariff_templates add column source_reference text;   -- the BERC notification the row was entered from
alter table public.tariff_templates add constraint tariff_templates_load_range
  check (min_load_kw is null or max_load_kw is null or max_load_kw >= min_load_kw);
-- rows now cite the order by reference; source_url stays for a link when there is one
alter table public.tariff_templates alter column source_url drop not null;
alter table public.tariff_templates add constraint tariff_templates_cited
  check (source_reference is not null or source_url is not null);
create unique index tariff_templates_class_from_idx on public.tariff_templates (class_code, effective_from)
  where class_code is not null;

alter table public.factories add column sanctioned_load_kw numeric check (sanctioned_load_kw is null or sanctioned_load_kw > 0);
alter table public.factories add column tariff_class text;
alter table public.factories add column rate_mode text not null default 'tou' check (rate_mode in ('tou', 'flat'));

-- effective_tariffs gains the template's class, flat rate and demand basis (new columns at the end)
create or replace view public.effective_tariffs with (security_invoker = true) as
select t.id, t.factory_id, t.name, t.active, t.template_id, tt.name as template_name, tt.source_url as template_source_url,
       coalesce(t.peak_start, tt.peak_start) as peak_start,
       coalesce(t.peak_end, tt.peak_end) as peak_end,
       coalesce(t.peak_bdt_per_kwh, tt.peak_rate) as peak_bdt_per_kwh,
       coalesce(t.offpeak_bdt_per_kwh, tt.offpeak_rate) as offpeak_bdt_per_kwh,
       coalesce(t.demand_charge_bdt_per_kw, tt.demand_charge, 0) as demand_charge_bdt_per_kw,
       t.valid_from,
       t.peak_start as own_peak_start, t.peak_end as own_peak_end, t.peak_bdt_per_kwh as own_peak_bdt_per_kwh,
       t.offpeak_bdt_per_kwh as own_offpeak_bdt_per_kwh, t.demand_charge_bdt_per_kw as own_demand_charge_bdt_per_kw,
       tt.class_code as template_class_code, tt.flat_rate as flat_bdt_per_kwh, tt.demand_basis,
       tt.source_reference as template_source_reference
  from public.tariffs t
  left join public.tariff_templates tt on tt.id = t.template_id;
grant select on public.effective_tariffs to authenticated, service_role;
