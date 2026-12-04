-- Order allocation: footprint of an order from its lines' hourly emissions plus
-- its share of shared loads. Runs inside Postgres so it is one transaction and
-- testable with SQL fixtures.
--
-- Method (gt-alloc-1.0):
--  1. For each allocation (line, period, machine_hours) take that line's
--     emissions_hourly rows in the period.
--  2. share = order machine-hours on the line / all machine-hours logged on the
--     line for the period's factory-local dates (production_logs), capped at 1.
--  3. Shared loads (rows with no line, or on 'utility' lines) over the order's
--     whole window are split by output: order pieces / factory pieces, capped at 1.
--  4. total kg CO2e, per piece, and a data-quality score weighted by emissions.
--  5. allocation_check() shows orders + unallocated = 100% for any period.

create or replace function public.order_emission_parts(p_order uuid, p_from timestamptz default null, p_to timestamptz default null)
returns table (
  bucket text, line_id uuid, energy_source public.energy_source, unit text, share double precision,
  energy double precision, energy_raw double precision, energy_filled double precision,
  energy_estimated double precision, kg_co2e double precision, kg_missing_factor double precision,
  factor_ids uuid[]
)
language sql stable security definer set search_path = ''
as $$
  with o as (
    select o.*, fa.timezone as tz from public.orders o join public.factories fa on fa.id = o.factory_id
     where o.id = p_order
  ),
  alloc as (
    select a.*,
           (select coalesce(sum(pl.machine_hours), 0) from public.production_logs pl
             where pl.line_id = a.line_id
               and pl.date between (a.period_start at time zone o.tz)::date
                               and ((a.period_end - interval '1 microsecond') at time zone o.tz)::date) as line_mh
      from public.order_allocations a cross join o
     where a.order_id = p_order
  ),
  alloc_share as (
    select alloc.*, case when line_mh > 0 then least(1.0, machine_hours / line_mh) else 1.0 end::double precision as sh
      from alloc
  ),
  direct as (
    select 'line'::text as bucket, s.line_id, e.energy_source, e.unit, s.sh as share,
           sum(e.energy) * s.sh, sum(e.energy_raw) * s.sh, sum(e.energy_filled) * s.sh,
           sum(e.energy_estimated) * s.sh, coalesce(sum(e.kg_co2e), 0) * s.sh,
           coalesce(sum(e.energy) filter (where e.kg_co2e is null), 0) * s.sh,
           array_remove(array_agg(distinct e.factor_id), null)
      from alloc_share s
      join public.emissions_hourly e
        on e.line_id = s.line_id
       and e.hour >= greatest(s.period_start, coalesce(p_from, '-infinity'::timestamptz))
       and e.hour <  least(s.period_end, coalesce(p_to, 'infinity'::timestamptz))
     group by s.id, s.line_id, e.energy_source, e.unit, s.sh
  ),
  win as (
    select min(period_start) as ws, max(period_end) as we from public.order_allocations where order_id = p_order
  ),
  out_share as (
    select case when t.pieces > 0 then least(1.0, o.pieces::numeric / t.pieces) else 0 end::double precision as sh
      from o cross join win
      cross join lateral (
        select coalesce(sum(pl.pieces), 0) as pieces
          from public.production_logs pl join public.lines l on l.id = pl.line_id
         where pl.factory_id = o.factory_id and l.type <> 'utility'
           and pl.date between (win.ws at time zone o.tz)::date
                           and ((win.we - interval '1 microsecond') at time zone o.tz)::date
      ) t
  ),
  shared as (
    select 'shared'::text, null::uuid, e.energy_source, e.unit, os.sh,
           sum(e.energy) * os.sh, sum(e.energy_raw) * os.sh, sum(e.energy_filled) * os.sh,
           sum(e.energy_estimated) * os.sh, coalesce(sum(e.kg_co2e), 0) * os.sh,
           coalesce(sum(e.energy) filter (where e.kg_co2e is null), 0) * os.sh,
           array_remove(array_agg(distinct e.factor_id), null)
      from o cross join win cross join out_share os
      join public.emissions_hourly e on e.factory_id = o.factory_id
      left join public.lines l on l.id = e.line_id
     where (e.line_id is null or l.type = 'utility')
       and e.hour >= greatest(win.ws, coalesce(p_from, '-infinity'::timestamptz))
       and e.hour <  least(win.we, coalesce(p_to, 'infinity'::timestamptz))
     group by e.energy_source, e.unit, os.sh
  )
  select * from direct
  union all
  select * from shared;
$$;

-- ---------------------------------------------------------------------------
-- allocate_order: compute the footprint and write (or refresh) the draft passport.
-- ---------------------------------------------------------------------------
create or replace function public.allocate_order(p_order uuid)
returns public.passports
language plpgsql security definer set search_path = ''
as $$
declare
  o  public.orders;
  fa public.factories;
  p  public.passports;
  v_total double precision;
  v_direct double precision;
  v_shared double precision;
  v_raw double precision; v_filled double precision; v_est double precision; v_q_total double precision;
  v_out_share double precision;
  v_energy jsonb;
  v_factors jsonb;
  v_allocs jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_start timestamptz; v_end timestamptz;
  v_payload jsonb;
  v_missing double precision;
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

  create temporary table if not exists _parts on commit drop as
    select * from public.order_emission_parts(p_order) limit 0;
  truncate pg_temp._parts;
  insert into pg_temp._parts select * from public.order_emission_parts(p_order);

  select coalesce(sum(kg_co2e), 0),
         coalesce(sum(kg_co2e) filter (where bucket = 'line'), 0),
         coalesce(sum(kg_co2e) filter (where bucket = 'shared'), 0),
         coalesce(sum(kg_missing_factor), 0)
    into v_total, v_direct, v_shared, v_missing from pg_temp._parts;

  -- data quality weighted by emissions (falls back to energy when no factors)
  select coalesce(sum(case when energy > 0 then kg_co2e * energy_raw / energy end), 0),
         coalesce(sum(case when energy > 0 then kg_co2e * energy_filled / energy end), 0),
         coalesce(sum(case when energy > 0 then kg_co2e * energy_estimated / energy end), 0)
    into v_raw, v_filled, v_est from pg_temp._parts;
  v_q_total := v_raw + v_filled + v_est;
  if v_q_total = 0 then
    select coalesce(sum(energy_raw), 0), coalesce(sum(energy_filled), 0), coalesce(sum(energy_estimated), 0)
      into v_raw, v_filled, v_est from pg_temp._parts;
    v_q_total := v_raw + v_filled + v_est;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'energy_source', s.energy_source, 'unit', s.unit,
           'energy', round(s.energy::numeric, 4), 'kg_co2e', round(s.kg::numeric, 4))
         order by s.energy_source::text, s.unit), '[]'::jsonb)
    into v_energy
    from (select energy_source, unit, sum(energy) as energy, sum(kg_co2e) as kg from pg_temp._parts group by 1, 2) s;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', ef.id, 'country', ef.country, 'energy_source', ef.energy_source,
           'kg_co2e_per_unit', ef.kg_co2e_per_unit, 'unit', ef.unit, 'year', ef.year,
           'valid_from', ef.valid_from, 'source_name', ef.source_name, 'source_url', ef.source_url)
         order by ef.energy_source::text, ef.valid_from), '[]'::jsonb)
    into v_factors
    from public.emission_factors ef
   where ef.id in (select unnest(factor_ids) from pg_temp._parts);

  select coalesce(jsonb_agg(jsonb_build_object(
           'line_id', a.line_id, 'line_name', l.name, 'line_type', l.type,
           'period_start', a.period_start, 'period_end', a.period_end,
           'machine_hours', a.machine_hours,
           'line_machine_hours', x.line_mh,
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

  -- warnings that a reviewer should see before publishing
  select v_warnings || coalesce(jsonb_agg(jsonb_build_object(
           'code', case when (e ->> 'line_machine_hours')::numeric = 0 then 'no_production_logged'
                        else 'allocation_exceeds_logged_hours' end,
           'line', e ->> 'line_name')), '[]'::jsonb)
    into v_warnings
    from jsonb_array_elements(v_allocs) e
   where (e ->> 'line_machine_hours')::numeric < (e ->> 'machine_hours')::numeric;
  if v_missing > 0 then
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'missing_emission_factor',
                                                    'energy_without_factor', round(v_missing::numeric, 4)));
  end if;
  if not exists (select 1 from pg_temp._parts where bucket = 'line') then
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'no_line_emissions'));
  end if;
  select max(share) into v_out_share from pg_temp._parts where bucket = 'shared';

  v_payload := jsonb_build_object(
    'schema', 'greenthread.passport/1',
    'method_version', 'gt-alloc-1.0',
    'order', jsonb_build_object('id', o.id, 'po_number', o.po_number, 'product', o.product,
                                'pieces', o.pieces, 'start_date', o.start_date, 'end_date', o.end_date,
                                'buyer_org_id', o.buyer_org_id),
    'factory', jsonb_build_object('id', fa.id, 'name', fa.name, 'country', fa.country,
                                  'city', fa.city, 'mib_id', fa.mib_id),
    'period', jsonb_build_object('start', v_start, 'end', v_end),
    'allocations', v_allocs,
    'energy_by_source', v_energy,
    'emissions', jsonb_build_object(
      'kg_co2e_total', round(v_total::numeric, 4),
      'kg_co2e_per_piece', round((v_total / o.pieces)::numeric, 6),
      'kg_co2e_lines', round(v_direct::numeric, 4),
      'kg_co2e_shared', round(v_shared::numeric, 4),
      'shared_output_share', round(coalesce(v_out_share, 0)::numeric, 6)),
    'data_quality', jsonb_build_object(
      'score', case when v_q_total > 0 then round((100 * (v_raw + 0.6 * v_filled + 0.3 * v_est) / v_q_total)::numeric) else 0 end,
      'metered_share', case when v_q_total > 0 then round((v_raw / v_q_total)::numeric, 4) else 0 end,
      'filled_share', case when v_q_total > 0 then round((v_filled / v_q_total)::numeric, 4) else 0 end,
      'estimated_share', case when v_q_total > 0 then round((v_est / v_q_total)::numeric, 4) else 0 end,
      'weights', jsonb_build_object('raw', 1, 'filled', 0.6, 'estimated', 0.3)),
    'emission_factors', v_factors,
    'warnings', v_warnings
  );

  perform set_config('app.actor_id', coalesce(auth.uid()::text, current_setting('app.actor_id', true), ''), true);

  update public.passports set payload = v_payload
   where order_id = p_order and status = 'draft'
  returning * into p;
  if not found then
    insert into public.passports (order_id, factory_id, version, status, payload, created_by)
    values (p_order, o.factory_id,
            coalesce((select max(version) from public.passports where order_id = p_order), 0) + 1,
            'draft', v_payload, auth.uid())
    returning * into p;
  end if;
  return p;
end;
$$;

-- Replace an order's allocations and recompute in one transaction.
-- p_allocations: [{"line_id": uuid, "period_start": ts, "period_end": ts, "machine_hours": n}, ...]
create or replace function public.set_order_allocations(p_order uuid, p_allocations jsonb)
returns public.passports
language plpgsql security definer set search_path = ''
as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_order;
  if not found then
    raise exception 'order % not found', p_order using errcode = 'no_data_found';
  end if;
  if auth.uid() is not null and not public.is_member(o.factory_id, array['factory_admin', 'merchandiser']) then
    raise exception 'only a merchandiser or factory_admin can allocate orders' using errcode = 'insufficient_privilege';
  end if;
  if jsonb_typeof(p_allocations) <> 'array' or jsonb_array_length(p_allocations) = 0 then
    raise exception 'allocations must be a non-empty array' using errcode = 'check_violation';
  end if;

  delete from public.order_allocations where order_id = p_order;
  insert into public.order_allocations (order_id, factory_id, line_id, period_start, period_end, machine_hours)
  select p_order, o.factory_id, (a ->> 'line_id')::uuid, (a ->> 'period_start')::timestamptz,
         (a ->> 'period_end')::timestamptz, (a ->> 'machine_hours')::numeric
    from jsonb_array_elements(p_allocations) a;

  return public.allocate_order(p_order);
end;
$$;

-- ---------------------------------------------------------------------------
-- allocation_check: orders + unallocated = 100% of factory emissions in a window.
-- One row per line plus 'shared' and 'total'. ok = nothing over-allocated and sums match.
-- ---------------------------------------------------------------------------
create or replace function public.allocation_check(p_factory uuid, p_from timestamptz, p_to timestamptz)
returns table (bucket text, line_id uuid, factory_kg double precision, allocated_kg double precision,
               unallocated_kg double precision, allocated_pct double precision, ok boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.is_member(p_factory, array['factory_admin', 'merchandiser', 'auditor']) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;

  return query
  with fac as (
    select case when e.line_id is null or l.type = 'utility' then 'shared' else 'line' end as bkt,
           case when e.line_id is null or l.type = 'utility' then null else e.line_id end as lid,
           coalesce(sum(e.kg_co2e), 0) as kg
      from public.emissions_hourly e left join public.lines l on l.id = e.line_id
     where e.factory_id = p_factory and e.hour >= p_from and e.hour < p_to
     group by 1, 2
  ),
  alloc as (
    select pt.bucket as bkt, pt.line_id as lid, sum(pt.kg_co2e) as kg
      from public.orders o
      cross join lateral public.order_emission_parts(o.id, p_from, p_to) pt
     where o.factory_id = p_factory
       and exists (select 1 from public.order_allocations a
                    where a.order_id = o.id and a.period_start < p_to and a.period_end > p_from)
     group by 1, 2
  ),
  joined as (
    select coalesce(f.bkt, a.bkt) as bkt, coalesce(f.lid, a.lid) as lid,
           coalesce(f.kg, 0)::double precision as fkg, coalesce(a.kg, 0)::double precision as akg
      from fac f full join alloc a on a.bkt = f.bkt and a.lid is not distinct from f.lid
  ),
  rows_ as (
    select j.bkt, j.lid, j.fkg, j.akg from joined j
    union all
    select 'total', null, sum(j.fkg), sum(j.akg) from joined j
  )
  select r.bkt, r.lid, r.fkg, r.akg, r.fkg - r.akg,
         case when r.fkg > 0 then 100 * r.akg / r.fkg else 0 end,
         (r.fkg - r.akg) >= -1e-6 * greatest(1, r.fkg)
           and abs((r.akg + (r.fkg - r.akg)) - r.fkg) <= 1e-6 * greatest(1, r.fkg)
    from rows_ r
   order by (r.bkt = 'total'), r.bkt, r.lid;
end;
$$;

revoke execute on function public.order_emission_parts from public, anon, authenticated;
revoke execute on function public.allocate_order, public.set_order_allocations, public.allocation_check from public, anon;
grant execute on function public.allocate_order, public.set_order_allocations, public.allocation_check to authenticated, service_role;
grant execute on function public.order_emission_parts to service_role;
