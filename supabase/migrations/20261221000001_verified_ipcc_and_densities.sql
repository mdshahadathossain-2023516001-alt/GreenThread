-- Verified IPCC values and assumed fuel densities (README "Known limitations").
--
-- 1. Per-TJ factors and net calorific values for natural gas and gas/diesel oil,
--    checked on 2026-12-21 against Commission Implementing Regulation (EU) 2018/2066,
--    Annex VI, Table 1, which reproduces the IPCC 2006 GL values:
--      Natural gas     56,1 t CO2/TJ   NCV 48,0 TJ/Gg   (source column: IPCC 2006 GL)
--      Gas/Diesel oil  74,1 t CO2/TJ   NCV 43,0 TJ/Gg   (source column: IPCC 2006 GL)
--    https://www.legislation.gov.uk/eur/2018/2066/annex/VI
--    Factor rows are versioned (never updated), so the verified values are new rows.
-- 2. Densities are ASSUMPTIONS, not verified values: diesel 0.84 kg/L, natural gas
--    0.68 kg/m3 (about 15 C, near-pure methane; Bangladesh gas is 95-99% methane).
--    fuel_properties gets a status (verified / unverified / assumption) and a note.
-- 3. A factor derived from an assumed input is "estimated": emission_factors.estimated,
--    value_status on passport factors, source_type "estimated" (never "measured") on
--    every passport figure that uses it, a passport warning and a plausibility flag.
-- 4. New per-unit factors for Titas gas (kg CO2/m3) and diesel (kg CO2/L) are derived
--    from these inputs and replace the earlier ones for all data (valid from
--    2020-01-02, the day after the earlier rows, because factor rows are versioned by
--    valid_from). Inserting them recomputes the affected emissions.

-- ---------------------------------------------------------------------------
-- Schema: status of fuel properties, "estimated" factors
-- ---------------------------------------------------------------------------
alter table public.fuel_properties add column status text not null default 'unverified'
  check (status in ('verified', 'unverified', 'assumption'));
alter table public.fuel_properties add column note text;
update public.fuel_properties set status = case when verified then 'verified' else 'unverified' end;
alter table public.fuel_properties add constraint fuel_properties_verified_matches_status
  check (verified = (status = 'verified'));

-- true when the factor rests on an assumed input (e.g. a density): its value is an
-- estimate even when every published source behind it was checked
alter table public.emission_factors add column estimated boolean not null default false;
alter table public.emission_factors add constraint emission_factors_estimated_not_verified
  check (not (estimated and verified));

-- ---------------------------------------------------------------------------
-- 1. Verified per-TJ factors (new versions of e...06 and e...07)
-- ---------------------------------------------------------------------------
insert into public.emission_factors (id, country, energy_source, kg_co2e_per_unit, unit, year, valid_from,
                                     source_name, source_url, verified, notes) values
  ('e0000000-0000-4000-8000-000000000008', 'GLOBAL', 'natural_gas', 56100, 'TJ', 2006, '2018-12-19',
   'IPCC 2006 GL via EU 2018/2066 Annex VI, Table 1: natural gas, 56.1 t CO2/TJ',
   'https://www.legislation.gov.uk/eur/2018/2066/annex/VI', true,
   'Checked against Table 1 on 2026-12-21 (56,1 t CO2/TJ, NCV 48,0 TJ/Gg, source IPCC 2006 GL). Supersedes e0000000-0000-4000-8000-000000000006.'),
  ('e0000000-0000-4000-8000-000000000009', 'GLOBAL', 'diesel', 74100, 'TJ', 2006, '2018-12-19',
   'IPCC 2006 GL via EU 2018/2066 Annex VI, Table 1: gas/diesel oil, 74.1 t CO2/TJ',
   'https://www.legislation.gov.uk/eur/2018/2066/annex/VI', true,
   'Checked against Table 1 on 2026-12-21 (74,1 t CO2/TJ, NCV 43,0 TJ/Gg, source IPCC 2006 GL). Supersedes e0000000-0000-4000-8000-000000000007.')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 1-2. Calorific values (verified) and densities (assumptions). Upserts, because
-- on a fresh database this migration runs before seed.sql inserts these rows.
-- ---------------------------------------------------------------------------
insert into public.fuel_properties (fuel, property, value, unit, source_name, source_url, verified, status, todo, note)
values
  ('natural_gas', 'ncv', 48.0, 'TJ/Gg', 'IPCC 2006 GL via EU 2018/2066 Annex VI, Table 1 (natural gas NCV)',
   'https://www.legislation.gov.uk/eur/2018/2066/annex/VI', true, 'verified', null,
   'Checked against Table 1 on 2026-12-21: 48,0 TJ/Gg. Titas gas may differ from this IPCC default; its own gas analysis would be better.'),
  ('diesel', 'ncv', 43.0, 'TJ/Gg', 'IPCC 2006 GL via EU 2018/2066 Annex VI, Table 1 (gas/diesel oil NCV)',
   'https://www.legislation.gov.uk/eur/2018/2066/annex/VI', true, 'verified', null,
   'Checked against Table 1 on 2026-12-21: 43,0 TJ/Gg.'),
  ('natural_gas', 'density', 0.68, 'kg/m3', 'Assumption: near-pure methane at about 15 C', null, false, 'assumption', null,
   'Assumption, not a measured value: Bangladesh pipeline gas is 95-99% methane, and methane at about 15 C and 1 atm is about 0.68 kg/m3. Replace with the density at billing reference conditions from the Titas / Petrobangla gas analysis.'),
  ('diesel', 'density', 0.84, 'kg/L', 'Assumption: typical automotive diesel at 15 C', null, false, 'assumption', null,
   'Assumption, not a measured value: diesel is typically 0.82-0.86 kg/L at 15 C. Replace with the density from the BPC / BSTI diesel specification.')
on conflict (fuel, property, valid_from) do update
  set value = excluded.value, unit = excluded.unit, source_name = excluded.source_name, source_url = excluded.source_url,
      verified = excluded.verified, status = excluded.status, todo = excluded.todo, note = excluded.note;

-- ---------------------------------------------------------------------------
-- derive_fuel_factor: verified only when every input is verified; estimated when
-- any input is an assumption
-- ---------------------------------------------------------------------------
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
  v_estimated boolean;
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
  v_estimated := ncv.status = 'assumption' or dens.status = 'assumption';
  -- kg CO2/unit = kg CO2/TJ x TJ/Gg x Gg/kg x kg/unit   (1 Gg = 1e6 kg)
  per_unit := tj.kg_co2e_per_unit * ncv.value / 1e6 * dens.value;
  insert into public.emission_factors (country, energy_source, kg_co2e_per_unit, unit, year, valid_from,
                                       source_name, source_url, verified, estimated, notes)
  values (p_country, p_fuel, round(per_unit, 6), p_unit, extract(year from p_valid_from)::int, p_valid_from,
          format('%s x NCV %s %s (%s) x density %s %s (%s)', tj.source_name, ncv.value, ncv.unit, ncv.source_name,
                 dens.value, dens.unit, dens.source_name),
          tj.source_url,
          not v_estimated and tj.verified and ncv.status = 'verified' and dens.status = 'verified',
          v_estimated,
          concat_ws(' ', 'derived by derive_fuel_factor().',
                    case when v_estimated then 'Estimated: ' || concat_ws(' ',
                      case when ncv.status = 'assumption' then 'calorific value ' || ncv.value || ' ' || ncv.unit || ' is an assumption.' end,
                      case when dens.status = 'assumption' then 'density ' || dens.value || ' ' || dens.unit || ' is an assumption.' end) end))
  returning * into r;
  return r;
end;
$$;
revoke execute on function public.derive_fuel_factor from public, anon, authenticated;
grant execute on function public.derive_fuel_factor to service_role;

-- ---------------------------------------------------------------------------
-- Provenance: a figure computed with an estimated factor is "estimated" (or weaker),
-- never "measured" or "bill", and its confidence is capped at the estimated level.
-- (Same signature as before; stable now, because it reads the factors.)
-- ---------------------------------------------------------------------------
create or replace function public.pv(p_value double precision, p_measured double precision, p_bill double precision,
                                     p_estimated double precision, p_simulated double precision, p_ref text,
                                     p_factor_ids uuid[] default null, p_digits integer default 4)
returns jsonb
language sql stable set search_path = ''
as $$
  with t as (select coalesce(p_measured, 0) m, coalesce(p_bill, 0) b, coalesce(p_estimated, 0) e, coalesce(p_simulated, 0) s),
  k as (select m, b, e, s, m + b + e + s as total from t),
  f as (select coalesce(bool_or(ef.estimated), false) as est
          from public.emission_factors ef where ef.id = any (coalesce(p_factor_ids, '{}'::uuid[])))
  select jsonb_strip_nulls(jsonb_build_object(
    'value', round(coalesce(p_value, 0)::numeric, p_digits),
    'source_type', case when total <= 0 then 'estimated'
                        when s > 0 then 'simulated' when e > 0 or f.est then 'estimated' when b > 0 then 'bill' else 'measured' end,
    'confidence', case when total <= 0 then 0
                       else least(round((m * 0.97 + b * 0.90 + e * 0.60 + s * 0.50)::numeric / total::numeric, 2),
                                  case when f.est then 0.60 else 1 end) end,
    'factor_status', case when f.est then 'estimated' end,
    'source_ref', p_ref,
    'factor_id', case when cardinality(p_factor_ids) = 1 then p_factor_ids[1] end,
    'factor_ids', case when cardinality(p_factor_ids) > 1 then to_jsonb(p_factor_ids) end))
  from k, f;
$$;

-- ---------------------------------------------------------------------------
-- Plausibility: estimated factors get their own flag (blocking: the compliance
-- officer accepts the assumption with a comment); "unverified" now means only
-- factors not yet checked against their source
-- ---------------------------------------------------------------------------
insert into public.plausibility_rules (rule, threshold, severity, description) values
  ('estimated_factor', null, 'blocking',
   'an emission factor used rests on an assumed fuel property (e.g. density), so the emissions are estimated')
on conflict (rule) do nothing;

-- allocate_order: factor value_status and an estimated-factor warning in the payload
create or replace function public.allocate_order(p_order uuid)
returns public.passports
language plpgsql security definer set search_path = ''
as $$
declare
  o  public.orders;
  fa public.factories;
  p  public.passports;
  t record;
  v_out_share double precision;
  v_energy jsonb;
  v_breakdown jsonb;
  v_factors jsonb;
  v_allocs jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_start timestamptz; v_end timestamptz;
  v_ref text;
  v_payload jsonb;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then
    raise exception 'order % not found', p_order using errcode = 'no_data_found';
  end if;
  if auth.uid() is not null and not public.is_member(o.factory_id, array['factory_admin', 'merchandiser']) then
    raise exception 'only a merchandiser or factory_admin can allocate orders' using errcode = 'insufficient_privilege';
  end if;
  select * into fa from public.factories where id = o.factory_id;

  select min(period_start), max(period_end) into v_start, v_end from public.order_allocations where order_id = p_order;
  if v_start is null then
    raise exception 'order % has no allocations', o.po_number using errcode = 'check_violation';
  end if;
  v_ref := format('order:%s %s..%s', o.po_number, (v_start at time zone fa.timezone)::date,
                  ((v_end - interval '1 microsecond') at time zone fa.timezone)::date);

  create temporary table if not exists _parts on commit drop as
    select * from public.order_emission_parts(p_order) limit 0;
  truncate pg_temp._parts;
  insert into pg_temp._parts select * from public.order_emission_parts(p_order);

  -- totals by bucket with their provenance mix
  select coalesce(sum(kg_co2e), 0) as kg, coalesce(sum(kg_co2e) filter (where bucket = 'line'), 0) as kg_lines,
         coalesce(sum(kg_co2e) filter (where bucket = 'shared'), 0) as kg_shared,
         coalesce(sum(kg_missing_factor), 0) as missing,
         -- provenance weights: each part's kg split by its energy mix
         coalesce(sum(case when energy > 0 then kg_co2e * energy_raw / energy end), 0) as w_m,
         coalesce(sum(case when energy > 0 then kg_co2e * energy_estimated / energy end), 0) as w_b,
         coalesce(sum(case when energy > 0 then kg_co2e * energy_filled / energy end), 0) as w_e,
         coalesce(sum(case when energy > 0 then kg_co2e * energy_simulated / energy end), 0) as w_s,
         coalesce(sum(case when energy > 0 and bucket = 'line' then kg_co2e * energy_raw / energy end), 0) as l_m,
         coalesce(sum(case when energy > 0 and bucket = 'line' then kg_co2e * energy_estimated / energy end), 0) as l_b,
         coalesce(sum(case when energy > 0 and bucket = 'line' then kg_co2e * energy_filled / energy end), 0) as l_e,
         coalesce(sum(case when energy > 0 and bucket = 'line' then kg_co2e * energy_simulated / energy end), 0) as l_s,
         coalesce(sum(case when energy > 0 and bucket = 'shared' then kg_co2e * energy_raw / energy end), 0) as s_m,
         coalesce(sum(case when energy > 0 and bucket = 'shared' then kg_co2e * energy_estimated / energy end), 0) as s_b,
         coalesce(sum(case when energy > 0 and bucket = 'shared' then kg_co2e * energy_filled / energy end), 0) as s_e,
         coalesce(sum(case when energy > 0 and bucket = 'shared' then kg_co2e * energy_simulated / energy end), 0) as s_s,
         coalesce(sum(energy_raw), 0) as e_m, coalesce(sum(energy_estimated), 0) as e_b,
         coalesce(sum(energy_filled), 0) as e_e, coalesce(sum(energy_simulated), 0) as e_s,
         array_remove(array_agg(distinct f), null) as fids
    into t
    from pg_temp._parts left join lateral unnest(factor_ids) f on true;

  select coalesce(jsonb_agg(jsonb_build_object(
           'energy_source', s.energy_source, 'unit', s.unit,
           'energy', public.pv(s.energy, s.m, s.b, s.e, s.s, v_ref || ' energy ' || s.energy_source::text, null),
           'kg_co2e', public.pv(s.kg, s.m, s.b, s.e, s.s, v_ref || ' ' || s.energy_source::text, s.fids))
         order by s.energy_source::text, s.unit), '[]'::jsonb)
    into v_energy
    from (select energy_source, unit, sum(energy) as energy, sum(kg_co2e) as kg, sum(energy_raw) as m,
                 sum(energy_estimated) as b, sum(energy_filled) as e, sum(energy_simulated) as s,
                 array_remove(array_agg(distinct f), null) as fids
            from pg_temp._parts left join lateral unnest(factor_ids) f on true group by 1, 2) s;

  select coalesce(jsonb_agg(jsonb_build_object(
           'bucket', b.bucket, 'line_id', b.line_id, 'line_name', coalesce(l.name, 'Shared loads'),
           'energy_source', b.energy_source, 'unit', b.unit,
           'energy', public.pv(b.energy, b.m, b.b, b.e, b.s,
                               case when b.bucket = 'line' then format('meters:line=%s %s', b.line_id, v_ref)
                                    else format('meters:shared factory=%s %s', o.factory_id, v_ref) end, null),
           'kg_co2e', public.pv(b.kg, b.m, b.b, b.e, b.s,
                                case when b.bucket = 'line' then format('meters:line=%s %s', b.line_id, v_ref)
                                     else format('meters:shared factory=%s %s', o.factory_id, v_ref) end, b.fids))
         order by b.kg desc, b.bucket, l.name, b.energy_source::text), '[]'::jsonb)
    into v_breakdown
    from (select bucket, line_id, energy_source, unit, sum(energy) as energy, sum(kg_co2e) as kg, sum(energy_raw) as m,
                 sum(energy_estimated) as b, sum(energy_filled) as e, sum(energy_simulated) as s,
                 array_remove(array_agg(distinct f), null) as fids
            from pg_temp._parts left join lateral unnest(factor_ids) f on true group by 1, 2, 3, 4) b
    left join public.lines l on l.id = b.line_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', ef.id, 'country', ef.country, 'energy_source', ef.energy_source,
           'kg_co2e_per_unit', ef.kg_co2e_per_unit, 'unit', ef.unit, 'year', ef.year,
           'valid_from', ef.valid_from, 'source_name', ef.source_name, 'source_url', ef.source_url,
           'verified', ef.verified,
           'value_status', case when ef.estimated then 'estimated' when ef.verified then 'verified' else 'unverified' end)
         order by ef.energy_source::text, ef.valid_from), '[]'::jsonb)
    into v_factors
    from public.emission_factors ef where ef.id = any (t.fids);

  select coalesce(jsonb_agg(jsonb_build_object(
           'line_id', a.line_id, 'line_name', l.name, 'line_type', l.type,
           'period_start', a.period_start, 'period_end', a.period_end,
           'machine_hours', a.machine_hours, 'line_machine_hours', x.line_mh,
           'share', round((case when x.line_mh > 0 then least(1.0, a.machine_hours / x.line_mh) else 1.0 end)::numeric, 6))
         order by a.period_start, l.name), '[]'::jsonb)
    into v_allocs
    from public.order_allocations a
    join public.lines l on l.id = a.line_id
    cross join lateral (
      select coalesce(sum(pl.machine_hours), 0) as line_mh from public.production_logs pl
       where pl.line_id = a.line_id
         and pl.date between (a.period_start at time zone fa.timezone)::date
                         and ((a.period_end - interval '1 microsecond') at time zone fa.timezone)::date) x
   where a.order_id = p_order;

  -- warnings a reviewer should see
  select v_warnings || coalesce(jsonb_agg(jsonb_build_object(
           'code', case when (e ->> 'line_machine_hours')::numeric = 0 then 'no_production_logged'
                        else 'allocation_exceeds_logged_hours' end, 'line', e ->> 'line_name')), '[]'::jsonb)
    into v_warnings
    from jsonb_array_elements(v_allocs) e
   where (e ->> 'line_machine_hours')::numeric < (e ->> 'machine_hours')::numeric;
  if t.missing > 0 then
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'missing_emission_factor',
                                                    'energy_without_factor', round(t.missing::numeric, 4)));
  end if;
  if not exists (select 1 from pg_temp._parts where bucket = 'line') then
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'no_line_emissions'));
  end if;
  if t.e_s > 0 then
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'contains_simulated_data',
      'note', 'Part of this footprint is simulated demo data, not measured.'));
  end if;
  if t.e_b > 0 and t.e_m + t.e_e + t.e_s = 0 then
    -- fairness: bill-only factories get bill values and a clear note, never a penalty factor
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'bill_only',
      'note', 'This factory reports from utility bills, not meters. Values come from approved bills; no penalty factor is applied.'));
  end if;
  if exists (select 1 from jsonb_array_elements(v_factors) f where f ->> 'value_status' = 'unverified') then
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'unverified_emission_factor',
      'note', 'At least one emission factor has not yet been checked against its cited source.'));
  end if;
  if exists (select 1 from jsonb_array_elements(v_factors) f where f ->> 'value_status' = 'estimated') then
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'estimated_emission_factor',
      'note', 'At least one emission factor rests on an assumed fuel property (such as density); the emissions that use it are estimated, not measured.'));
  end if;
  select max(share) into v_out_share from pg_temp._parts where bucket = 'shared';

  v_payload := jsonb_build_object(
    'schema', 'greenthread.passport/2',
    'method_version', 'gt-alloc-1.0',
    'provenance_version', 'gt-prov-1.0',
    'order', jsonb_build_object('id', o.id, 'po_number', o.po_number, 'product', o.product,
                                'pieces', o.pieces, 'start_date', o.start_date, 'end_date', o.end_date,
                                'buyer_org_id', o.buyer_org_id),
    'factory', jsonb_build_object('id', fa.id, 'name', fa.name, 'country', fa.country, 'city', fa.city, 'mib_id', fa.mib_id),
    'period', jsonb_build_object('start', v_start, 'end', v_end),
    'allocations', v_allocs,
    'energy_by_source', v_energy,
    'breakdown', v_breakdown,
    'emissions', jsonb_build_object(
      'kg_co2e_total', public.pv(t.kg, t.w_m, t.w_b, t.w_e, t.w_s, v_ref, t.fids),
      'kg_co2e_per_piece', public.pv(t.kg / o.pieces, t.w_m, t.w_b, t.w_e, t.w_s, v_ref || format(' / %s pieces', o.pieces), t.fids, 6),
      'kg_co2e_lines', public.pv(t.kg_lines, t.l_m, t.l_b, t.l_e, t.l_s, v_ref || ' production lines', t.fids),
      'kg_co2e_shared', public.pv(t.kg_shared, t.s_m, t.s_b, t.s_e, t.s_s, v_ref || ' shared loads by output share', t.fids),
      'shared_output_share', round(coalesce(v_out_share, 0)::numeric, 6)),
    'data_quality', jsonb_build_object(
      -- score as in plan 1 (measured 1, gap-filled 0.6, bill 0.3) plus simulated 0.5, weighted by kg CO2e
      'score', case when (t.w_m + t.w_b + t.w_e + t.w_s) > 0
                    then round((100 * (t.w_m + 0.3 * t.w_b + 0.6 * t.w_e + 0.5 * t.w_s) / (t.w_m + t.w_b + t.w_e + t.w_s))::numeric)
                    else 0 end,
      'shares', jsonb_build_object(
        'measured', case when t.w_m + t.w_b + t.w_e + t.w_s > 0 then round((t.w_m / (t.w_m + t.w_b + t.w_e + t.w_s))::numeric, 4) else 0 end,
        'bill', case when t.w_m + t.w_b + t.w_e + t.w_s > 0 then round((t.w_b / (t.w_m + t.w_b + t.w_e + t.w_s))::numeric, 4) else 0 end,
        'estimated', case when t.w_m + t.w_b + t.w_e + t.w_s > 0 then round((t.w_e / (t.w_m + t.w_b + t.w_e + t.w_s))::numeric, 4) else 0 end,
        'simulated', case when t.w_m + t.w_b + t.w_e + t.w_s > 0 then round((t.w_s / (t.w_m + t.w_b + t.w_e + t.w_s))::numeric, 4) else 0 end),
      'weights', jsonb_build_object('measured', 1, 'estimated', 0.6, 'simulated', 0.5, 'bill', 0.3),
      'confidence_by_type', jsonb_build_object('measured', public.source_confidence('measured'), 'bill', public.source_confidence('bill'),
                                               'estimated', public.source_confidence('estimated'),
                                               'simulated', public.source_confidence('simulated'))),
    'emission_factors', v_factors,
    'warnings', v_warnings
  );

  perform set_config('app.actor_id', coalesce(auth.uid()::text, current_setting('app.actor_id', true), ''), true);
  perform set_config('app.reviewing', 'on', true);

  -- a new allocation sends a passport under review or approved back to draft
  delete from public.passport_flags f
   using public.passports x where x.id = f.passport_id and x.order_id = p_order and x.status::text in ('draft', 'in_review', 'approved');
  update public.passports
     set payload = v_payload, status = 'draft', submitted_by = null, submitted_at = null,
         approved_by = null, approved_at = null, approval_comment = null
   where order_id = p_order and status::text in ('draft', 'in_review', 'approved')
  returning * into p;
  if not found then
    insert into public.passports (order_id, factory_id, version, status, payload, created_by)
    values (p_order, o.factory_id, coalesce((select max(version) from public.passports where order_id = p_order), 0) + 1,
            'draft', v_payload, auth.uid())
    returning * into p;
  end if;
  perform set_config('app.reviewing', 'off', true);
  return p;
end;
$$;

-- check_plausibility: separate flags for unverified and estimated factors
create or replace function public.check_plausibility(p_passport uuid)
returns setof public.passport_flags
language plpgsql security definer set search_path = ''
as $$
declare
  p public.passports;
  fa public.factories;
  r record;
  rules jsonb;
  m_end date; m0 date; m1 date;
  kwh_now double precision; pcs_now double precision; kwh_prev double precision; pcs_prev double precision;
  drop_share double precision;
  per_piece numeric;
  p5 numeric;
  est_share numeric;
  prev_factors jsonb;
  changed jsonb;
begin
  select * into p from public.passports where id = p_passport;
  if not found then
    raise exception 'passport % not found', p_passport using errcode = 'no_data_found';
  end if;
  if auth.uid() is not null and not public.is_member(p.factory_id, array['factory_admin', 'merchandiser', 'compliance_officer']) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  select * into fa from public.factories where id = p.factory_id;
  select jsonb_object_agg(rule, jsonb_build_object('enabled', enabled, 'threshold', threshold, 'severity', severity, 'description', description))
    into rules from public.plausibility_rules;

  delete from public.passport_flags where passport_id = p_passport and cleared_at is null;

  -- month-on-month drop in kWh per piece (factory level, electricity)
  if (rules -> 'mom_drop' ->> 'enabled')::boolean then
    m_end := (((p.payload -> 'period' ->> 'end')::timestamptz - interval '1 microsecond') at time zone fa.timezone)::date;
    m1 := date_trunc('month', m_end)::date;
    m0 := (m1 - interval '1 month')::date;
    select coalesce(sum(energy) filter (where hour >= (m1::timestamp at time zone fa.timezone)), 0),
           coalesce(sum(energy) filter (where hour < (m1::timestamp at time zone fa.timezone)), 0)
      into kwh_now, kwh_prev
      from public.emissions_hourly
     where factory_id = p.factory_id and unit = 'kWh'
       and hour >= (m0::timestamp at time zone fa.timezone)
       and hour < ((m1 + interval '1 month')::timestamp at time zone fa.timezone);
    select coalesce(sum(pl.pieces) filter (where pl.date >= m1), 0), coalesce(sum(pl.pieces) filter (where pl.date < m1), 0)
      into pcs_now, pcs_prev
      from public.production_logs pl join public.lines l on l.id = pl.line_id
     where pl.factory_id = p.factory_id and l.type <> 'utility'
       and pl.date >= m0 and pl.date < (m1 + interval '1 month')::date;
    if pcs_now > 0 and pcs_prev > 0 and kwh_prev > 0 then
      drop_share := 1 - (kwh_now / pcs_now) / (kwh_prev / pcs_prev);
      if drop_share > (rules -> 'mom_drop' ->> 'threshold')::numeric
         and not exists (select 1 from public.recommendations rc
                          where rc.factory_id = p.factory_id and rc.status = 'done'
                            and rc.status_changed_at >= (m0::timestamp at time zone fa.timezone)
                            and rc.status_changed_at < ((m1 + interval '1 month')::timestamp at time zone fa.timezone))
         and not exists (select 1 from public.schedules s
                          where s.factory_id = p.factory_id and s.status = 'accepted' and s.date >= m0
                            and s.date < (m1 + interval '1 month')::date) then
        insert into public.passport_flags (passport_id, factory_id, rule, severity, message, details)
        values (p_passport, p.factory_id, 'mom_drop', rules -> 'mom_drop' ->> 'severity',
                format('kWh per piece fell %s%% from %s to %s with no accepted recommendation or schedule explaining it',
                       round((100 * drop_share)::numeric, 1), to_char(m0, 'YYYY-MM'), to_char(m1, 'YYYY-MM')),
                jsonb_build_object('previous_kwh_per_piece', round((kwh_prev / pcs_prev)::numeric, 4),
                                   'current_kwh_per_piece', round((kwh_now / pcs_now)::numeric, 4),
                                   'drop', round(drop_share::numeric, 4), 'threshold', rules -> 'mom_drop' -> 'threshold'));
      end if;
    end if;
  end if;

  -- peer benchmark (5th percentile of the Climate TRACE textile benchmark, when loaded)
  if (rules -> 'peer_benchmark' ->> 'enabled')::boolean then
    per_piece := public.pv_value(p.payload -> 'emissions' -> 'kg_co2e_per_piece');
    select b.value into p5 from public.benchmarks b
     where b.country in (fa.country, 'GLOBAL') and b.sector = 'textiles_apparel'
       and b.metric = format('kg_co2e_per_piece_p%s', (rules -> 'peer_benchmark' ->> 'threshold')::int)
     order by (b.country = fa.country) desc, b.year desc limit 1;
    if p5 is null then
      insert into public.passport_flags (passport_id, factory_id, rule, severity, message)
      values (p_passport, p.factory_id, 'benchmark_missing', 'info',
              'No peer benchmark percentile is loaded, so the benchmark check could not run');
    elsif per_piece < p5 then
      insert into public.passport_flags (passport_id, factory_id, rule, severity, message, details)
      values (p_passport, p.factory_id, 'peer_benchmark', rules -> 'peer_benchmark' ->> 'severity',
              format('%s kg CO2e per piece is below the %sth percentile of the textile benchmark (%s)', per_piece,
                     (rules -> 'peer_benchmark' ->> 'threshold')::int, p5),
              jsonb_build_object('kg_co2e_per_piece', per_piece, 'benchmark', p5));
    end if;
  end if;

  -- data gaps: share of energy gap-filled by a model (bills do not count: fairness)
  if (rules -> 'data_gaps' ->> 'enabled')::boolean then
    est_share := coalesce((p.payload -> 'data_quality' -> 'shares' ->> 'estimated')::numeric,
                          (p.payload -> 'data_quality' ->> 'filled_share')::numeric, 0);
    if est_share > (rules -> 'data_gaps' ->> 'threshold')::numeric then
      insert into public.passport_flags (passport_id, factory_id, rule, severity, message, details)
      values (p_passport, p.factory_id, 'data_gaps', rules -> 'data_gaps' ->> 'severity',
              format('%s%% of the footprint is estimated (gap-filled)', round(100 * est_share, 1)),
              jsonb_build_object('estimated_share', est_share, 'threshold', rules -> 'data_gaps' -> 'threshold'));
    end if;
  end if;

  -- factor change since the last passport for the same product
  if (rules -> 'factor_change' ->> 'enabled')::boolean then
    select x.payload -> 'emission_factors' into prev_factors
      from public.passports x join public.orders ox on ox.id = x.order_id
      join public.orders oc on oc.id = p.order_id
     where x.factory_id = p.factory_id and x.id <> p.id and x.order_id <> p.order_id
       and x.status::text in ('published', 'superseded') and lower(ox.product) = lower(oc.product)
     order by x.published_at desc limit 1;
    if prev_factors is not null then
      select jsonb_agg(f) into changed from jsonb_array_elements(p.payload -> 'emission_factors') f
       where not exists (select 1 from jsonb_array_elements(prev_factors) g where g ->> 'id' = f ->> 'id')
         and exists (select 1 from jsonb_array_elements(prev_factors) g
                      where g ->> 'energy_source' = f ->> 'energy_source' and g ->> 'unit' = f ->> 'unit');
      if changed is not null then
        insert into public.passport_flags (passport_id, factory_id, rule, severity, message, details)
        values (p_passport, p.factory_id, 'factor_change', rules -> 'factor_change' ->> 'severity',
                'An emission factor changed since the last passport for this product', jsonb_build_object('changed', changed));
      end if;
    end if;
  end if;

  -- factors not yet checked against their source
  if (rules -> 'unverified_factor' ->> 'enabled')::boolean then
    select jsonb_agg(jsonb_build_object('id', f ->> 'id', 'energy_source', f ->> 'energy_source', 'source_name', f ->> 'source_name'))
      into changed from jsonb_array_elements(p.payload -> 'emission_factors') f
     where coalesce(f ->> 'value_status', case when coalesce((f ->> 'verified')::boolean, false) then 'verified' else 'unverified' end)
           = 'unverified';
    if changed is not null then
      insert into public.passport_flags (passport_id, factory_id, rule, severity, message, details)
      values (p_passport, p.factory_id, 'unverified_factor', rules -> 'unverified_factor' ->> 'severity',
              format('%s emission factor(s) have not been checked against their cited source', jsonb_array_length(changed)),
              jsonb_build_object('factors', changed));
    end if;
  end if;

  -- factors that rest on an assumed fuel property (checked sources, one assumed input)
  if coalesce((rules -> 'estimated_factor' ->> 'enabled')::boolean, false) then
    select jsonb_agg(jsonb_build_object('id', f ->> 'id', 'energy_source', f ->> 'energy_source', 'source_name', f ->> 'source_name'))
      into changed from jsonb_array_elements(p.payload -> 'emission_factors') f where f ->> 'value_status' = 'estimated';
    if changed is not null then
      insert into public.passport_flags (passport_id, factory_id, rule, severity, message, details)
      values (p_passport, p.factory_id, 'estimated_factor', rules -> 'estimated_factor' ->> 'severity',
              format('%s emission factor(s) rest on an assumed fuel property (e.g. density); the emissions that use them are estimated',
                     jsonb_array_length(changed)),
              jsonb_build_object('factors', changed));
    end if;
  end if;

  -- simulated demo data
  if (rules -> 'simulated_data' ->> 'enabled')::boolean
     and coalesce((p.payload -> 'data_quality' -> 'shares' ->> 'simulated')::numeric, 0) > 0 then
    insert into public.passport_flags (passport_id, factory_id, rule, severity, message, details)
    values (p_passport, p.factory_id, 'simulated_data', rules -> 'simulated_data' ->> 'severity',
            format('%s%% of the footprint is simulated demo data',
                   round(100 * (p.payload -> 'data_quality' -> 'shares' ->> 'simulated')::numeric, 1)),
            jsonb_build_object('simulated_share', p.payload -> 'data_quality' -> 'shares' -> 'simulated'));
  end if;

  return query select * from public.passport_flags where passport_id = p_passport order by created_at, rule;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Per-unit factors from the verified values and the assumed densities
-- ---------------------------------------------------------------------------
select public.derive_fuel_factor('BD', 'natural_gas', 'm3', '2020-01-02');
select public.derive_fuel_factor('GLOBAL', 'diesel', 'L', '2020-01-02');
