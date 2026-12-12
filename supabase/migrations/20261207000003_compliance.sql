-- Plan 3, phase G: transparency, human approval and anti-greenwashing.
--
--   * compliance_officer can be held alongside another role (factory_members.extra_roles)
--   * passport payload v2: every carbon and energy figure is an object
--       {value, source_type, confidence, source_ref, factor_id}
--     source_type of a total is the weakest of its parts:
--       measured (meters) > bill (approved bills) > estimated (gap-filled by a model) > simulated (demo)
--   * status flow: draft -> in_review -> approved -> published (or rejected with a reason);
--     only a compliance officer approves, and signing refuses anything not approved
--   * check_plausibility(): flags the officer must clear before approving; thresholds in
--     plausibility_rules so the team can tune them
--   * buyers see only the fields the factory ticks in buyer_access.share_fields
--   * fairness: bill-only passports carry a note, never a penalty factor

-- ---------------------------------------------------------------------------
-- Roles: a person can hold compliance_officer alongside their main role
-- ---------------------------------------------------------------------------
alter table public.factory_members add column extra_roles public.member_role[] not null default '{}';

create or replace function public.is_member(fid uuid, roles text[] default null)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.factory_members m
    where m.factory_id = fid
      and m.user_id = auth.uid()
      and m.valid_from <= now()
      and (m.valid_until is null or m.valid_until > now())
      and (roles is null or m.role::text = any (roles) or m.extra_roles::text[] && roles)
  );
$$;

alter table public.profiles add column full_name text check (length(full_name) <= 200);
grant update (full_name) on public.profiles to authenticated;

-- compliance officers read what they review
alter policy "roles read orders" on public.orders
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor', 'compliance_officer'])
         or public.is_buyer_of(id));
alter policy "roles read allocations" on public.order_allocations
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor', 'compliance_officer']));
alter policy "roles read passports" on public.passports
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor', 'compliance_officer']));
alter policy "roles read emissions" on public.emissions_hourly
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager', 'merchandiser', 'auditor', 'compliance_officer']));
alter policy "admins and auditors read audit log" on public.audit_log
  using (public.is_member(factory_id, array['factory_admin', 'auditor', 'compliance_officer']));

-- ---------------------------------------------------------------------------
-- Passport approval columns and status rules
-- ---------------------------------------------------------------------------
alter table public.passports
  add column submitted_by uuid references auth.users (id),
  add column submitted_at timestamptz,
  add column approved_by uuid references auth.users (id),
  add column approved_at timestamptz,
  add column approval_comment text,
  add column rejected_by uuid references auth.users (id),
  add column rejected_at timestamptz,
  add column rejection_reason text;

alter table public.passports drop constraint passports_check;
alter table public.passports add constraint passports_signed_when_public check (
  status not in ('published', 'superseded')
  or (sha256 is not null and signature is not null and key_id is not null and public_slug is not null and published_at is not null));
alter table public.passports add constraint passports_rejected_has_reason check (
  status <> 'rejected' or coalesce(trim(rejection_reason), '') <> '');
alter table public.passports add constraint passports_approved_has_approver check (
  status not in ('approved', 'published') or approved_by is not null or published_at < '2026-12-07');
-- at most one passport per order is being worked on
create unique index passports_one_open on public.passports (order_id) where status in ('draft', 'in_review', 'approved');

-- Status changes go through the functions below (they set app.reviewing / app.publishing).
create or replace function public.guard_passport()
returns trigger
language plpgsql
as $$
declare
  reviewing boolean := coalesce(current_setting('app.reviewing', true), '') = 'on';
  publishing boolean := coalesce(current_setting('app.publishing', true), '') = 'on';
  o text;
  n text;
begin
  if tg_op = 'DELETE' then
    if old.status::text <> 'draft' then
      raise exception 'only drafts can be deleted' using errcode = 'insufficient_privilege';
    end if;
    return old;
  end if;
  o := old.status::text;
  n := new.status::text;

  if o in ('superseded', 'rejected') then
    raise exception '% passports are read-only', o using errcode = 'insufficient_privilege';
  end if;

  if o = 'published' then
    if n <> 'superseded'
       or new.payload is distinct from old.payload or new.sha256 is distinct from old.sha256
       or new.signature is distinct from old.signature or new.key_id is distinct from old.key_id
       or new.public_slug is distinct from old.public_slug or new.published_at is distinct from old.published_at
       or new.version is distinct from old.version or new.order_id is distinct from old.order_id
       or new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at then
      raise exception 'published passports are read-only; publish a new version instead' using errcode = 'insufficient_privilege';
    end if;
    new.superseded_at := coalesce(new.superseded_at, now());
    return new;
  end if;

  if n <> o then
    if n = 'published' then
      if not publishing or o <> 'approved' then
        raise exception 'only an approved passport is published, through publish_passport()' using errcode = 'insufficient_privilege';
      end if;
    elsif not reviewing then
      raise exception 'passport status changes go through submit_passport_for_review() and review_passport()'
        using errcode = 'insufficient_privilege';
    elsif not ((o = 'draft' and n = 'in_review') or (o = 'in_review' and n in ('approved', 'rejected'))
               or (o in ('in_review', 'approved') and n = 'draft')) then
      raise exception 'a passport cannot move from % to %', o, n using errcode = 'check_violation';
    end if;
  elsif o in ('in_review', 'approved') and new.payload is distinct from old.payload then
    raise exception 'a passport under review is frozen; changing it sends it back to draft' using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Provenance helpers
-- ---------------------------------------------------------------------------
-- Confidence by source type. measured: revenue-grade meters; bill: utility-billed
-- quantity spread over days; estimated: gap-filled by a model; simulated: demo data.
create or replace function public.source_confidence(p_type text)
returns numeric
language sql immutable set search_path = ''
as $$
  select case p_type when 'measured' then 0.97 when 'bill' then 0.90 when 'estimated' then 0.60
                     when 'simulated' then 0.50 else 0 end::numeric;
$$;

-- A figure with its provenance. The source type is the weakest one that contributes;
-- confidence is the energy-weighted mean of the parts' confidences.
create or replace function public.pv(p_value double precision, p_measured double precision, p_bill double precision,
                                     p_estimated double precision, p_simulated double precision, p_ref text,
                                     p_factor_ids uuid[] default null, p_digits integer default 4)
returns jsonb
language sql immutable set search_path = ''
as $$
  with t as (select coalesce(p_measured, 0) m, coalesce(p_bill, 0) b, coalesce(p_estimated, 0) e, coalesce(p_simulated, 0) s),
  k as (select m, b, e, s, m + b + e + s as total from t)
  select jsonb_strip_nulls(jsonb_build_object(
    'value', round(coalesce(p_value, 0)::numeric, p_digits),
    'source_type', case when total <= 0 then 'estimated'
                        when s > 0 then 'simulated' when e > 0 then 'estimated' when b > 0 then 'bill' else 'measured' end,
    'confidence', case when total <= 0 then 0
                       else round((m * 0.97 + b * 0.90 + e * 0.60 + s * 0.50)::numeric / total::numeric, 2) end,
    'source_ref', p_ref,
    'factor_id', case when cardinality(p_factor_ids) = 1 then p_factor_ids[1] end,
    'factor_ids', case when cardinality(p_factor_ids) > 1 then to_jsonb(p_factor_ids) end))
  from k;
$$;

-- ---------------------------------------------------------------------------
-- order_emission_parts: now splits simulated energy and bill energy
-- (energy_estimated = bill-based energy; energy_filled = gap-filled by a model)
-- ---------------------------------------------------------------------------
drop function if exists public.order_emission_parts(uuid, timestamptz, timestamptz);
create function public.order_emission_parts(p_order uuid, p_from timestamptz default null, p_to timestamptz default null)
returns table (
  bucket text, line_id uuid, energy_source public.energy_source, unit text, share double precision,
  energy double precision, energy_raw double precision, energy_filled double precision,
  energy_estimated double precision, energy_simulated double precision, kg_co2e double precision,
  kg_missing_factor double precision, factor_ids uuid[]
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
           sum(e.energy_estimated) * s.sh, sum(e.energy_simulated) * s.sh, coalesce(sum(e.kg_co2e), 0) * s.sh,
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
           sum(e.energy_estimated) * os.sh, sum(e.energy_simulated) * os.sh, coalesce(sum(e.kg_co2e), 0) * os.sh,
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
revoke execute on function public.order_emission_parts from public, anon, authenticated;
grant execute on function public.order_emission_parts to service_role;

-- the breakdown is now part of the v2 payload built by allocate_order
drop trigger if exists passports_breakdown on public.passports;
drop function if exists public.add_passport_breakdown();

-- ---------------------------------------------------------------------------
-- allocate_order v2: payload greenthread.passport/2 with provenance on every figure
-- ---------------------------------------------------------------------------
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
           'verified', ef.verified)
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
  if exists (select 1 from jsonb_array_elements(v_factors) f where not (f ->> 'verified')::boolean) then
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'unverified_emission_factor',
      'note', 'At least one emission factor has not yet been checked against its cited source.'));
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

-- ---------------------------------------------------------------------------
-- Plausibility rules and flags
-- ---------------------------------------------------------------------------
create table public.plausibility_rules (
  rule        text primary key,
  enabled     boolean not null default true,
  threshold   numeric,
  severity    text not null default 'blocking' check (severity in ('blocking', 'info')),
  description text not null,
  updated_at  timestamptz not null default now()
);
insert into public.plausibility_rules (rule, threshold, severity, description) values
  ('mom_drop', 0.30, 'blocking', 'kWh per piece fell more than this share month on month, with no accepted recommendation or schedule explaining it'),
  ('peer_benchmark', 5, 'blocking', 'kg CO2e per piece below this percentile of the Climate TRACE textile benchmark'),
  ('data_gaps', 0.20, 'blocking', 'more than this share of energy is estimated (gap-filled by a model)'),
  ('factor_change', null, 'blocking', 'an emission factor changed since the last passport for the same product'),
  ('unverified_factor', null, 'blocking', 'an emission factor used has not been checked against its cited source'),
  ('simulated_data', null, 'blocking', 'part of the footprint is simulated demo data'),
  ('benchmark_missing', null, 'info', 'no peer benchmark is loaded, so the benchmark check could not run');
alter table public.plausibility_rules enable row level security;
grant select on public.plausibility_rules to authenticated;
grant all on public.plausibility_rules to service_role;
create policy "signed-in users read rules" on public.plausibility_rules for select to authenticated using (true);

create table public.passport_flags (
  id           uuid primary key default gen_random_uuid(),
  passport_id  uuid not null references public.passports (id) on delete cascade,
  factory_id   uuid not null references public.factories (id) on delete cascade,
  rule         text not null references public.plausibility_rules (rule),
  severity     text not null,
  message      text not null,
  details      jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  cleared_by   uuid references auth.users (id),
  cleared_at   timestamptz,
  clear_note   text,
  check ((cleared_at is null) = (cleared_by is null)),
  check (cleared_at is null or length(trim(clear_note)) >= 3)
);
create index passport_flags_passport_idx on public.passport_flags (passport_id);
alter table public.passport_flags enable row level security;
grant select on public.passport_flags to authenticated;
grant all on public.passport_flags to service_role;
create policy "roles read flags" on public.passport_flags for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor', 'compliance_officer']));
create trigger audit_passport_flags after insert or update or delete on public.passport_flags
  for each row execute function public.audit_row();

-- figure value from a v1 (number) or v2 ({value, ...}) payload
create or replace function public.pv_value(j jsonb)
returns numeric
language sql immutable set search_path = ''
as $$
  select case jsonb_typeof(j) when 'object' then (j ->> 'value')::numeric when 'number' then (j #>> '{}')::numeric end;
$$;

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
      into changed from jsonb_array_elements(p.payload -> 'emission_factors') f where not coalesce((f ->> 'verified')::boolean, false);
    if changed is not null then
      insert into public.passport_flags (passport_id, factory_id, rule, severity, message, details)
      values (p_passport, p.factory_id, 'unverified_factor', rules -> 'unverified_factor' ->> 'severity',
              format('%s emission factor(s) have not been checked against their cited source', jsonb_array_length(changed)),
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
-- Approval flow
-- ---------------------------------------------------------------------------
create or replace function public.submit_passport_for_review(p_passport uuid)
returns public.passports
language plpgsql security definer set search_path = ''
as $$
declare p public.passports;
begin
  select * into p from public.passports where id = p_passport for update;
  if not found then
    raise exception 'passport % not found', p_passport using errcode = 'no_data_found';
  end if;
  if auth.uid() is not null and not public.is_member(p.factory_id, array['factory_admin', 'merchandiser']) then
    raise exception 'only a merchandiser or factory_admin can submit a passport for review' using errcode = 'insufficient_privilege';
  end if;
  if p.status::text <> 'draft' then
    raise exception 'only a draft can be submitted; this passport is %', p.status using errcode = 'check_violation';
  end if;
  perform set_config('app.actor_id', coalesce(auth.uid()::text, current_setting('app.actor_id', true), ''), true);
  perform set_config('app.reviewing', 'on', true);
  update public.passports set status = 'in_review', submitted_by = coalesce(auth.uid(), nullif(current_setting('app.actor_id', true), '')::uuid),
         submitted_at = now()
   where id = p_passport returning * into p;
  perform set_config('app.reviewing', 'off', true);
  perform public.check_plausibility(p_passport);
  return p;
end;
$$;

-- p_cleared: [{"flag_id": uuid, "note": text}] flags the officer clears with this decision.
create or replace function public.review_passport(p_passport uuid, p_decision text, p_comment text default null,
                                                  p_cleared jsonb default '[]'::jsonb)
returns public.passports
language plpgsql security definer set search_path = ''
as $$
declare
  p public.passports;
  c jsonb;
  n integer;
  actor uuid := auth.uid();
begin
  select * into p from public.passports where id = p_passport for update;
  if not found then
    raise exception 'passport % not found', p_passport using errcode = 'no_data_found';
  end if;
  if actor is null or not public.is_member(p.factory_id, array['compliance_officer']) then
    raise exception 'only a compliance officer can approve or reject a passport' using errcode = 'insufficient_privilege';
  end if;
  if p.status::text <> 'in_review' then
    raise exception 'only a passport in review can be decided; this one is %', p.status using errcode = 'check_violation';
  end if;
  if p_decision not in ('approve', 'reject') then
    raise exception 'decision must be approve or reject' using errcode = 'check_violation';
  end if;

  for c in select * from jsonb_array_elements(coalesce(p_cleared, '[]'::jsonb)) loop
    if length(trim(coalesce(c ->> 'note', ''))) < 3 then
      raise exception 'clearing a flag needs a note' using errcode = 'check_violation';
    end if;
    update public.passport_flags
       set cleared_by = actor, cleared_at = now(), clear_note = trim(c ->> 'note')
     where id = (c ->> 'flag_id')::uuid and passport_id = p_passport and cleared_at is null;
  end loop;

  perform set_config('app.reviewing', 'on', true);
  if p_decision = 'approve' then
    select count(*) into n from public.passport_flags
     where passport_id = p_passport and severity = 'blocking' and cleared_at is null;
    if n > 0 then
      raise exception '% plausibility flag(s) must be cleared before approval', n using errcode = 'check_violation';
    end if;
    update public.passports set status = 'approved', approved_by = actor, approved_at = now(),
           approval_comment = nullif(trim(p_comment), '')
     where id = p_passport returning * into p;
  else
    if length(trim(coalesce(p_comment, ''))) < 3 then
      raise exception 'rejecting a passport needs a reason' using errcode = 'check_violation';
    end if;
    update public.passports set status = 'rejected', rejected_by = actor, rejected_at = now(), rejection_reason = trim(p_comment)
     where id = p_passport returning * into p;
  end if;
  perform set_config('app.reviewing', 'off', true);
  return p;
end;
$$;

-- publish_passport: only an approved passport is signed
create or replace function public.publish_passport(
  p_passport uuid, p_payload jsonb, p_sha256 text, p_signature text, p_key_id text,
  p_slug text, p_published_at timestamptz, p_actor uuid, p_reason text default null)
returns public.passports
language plpgsql security definer set search_path = ''
as $$
declare
  d public.passports;
  prev public.passports;
  p public.passports;
begin
  select * into d from public.passports where id = p_passport for update;
  if not found then
    raise exception 'passport % not found', p_passport using errcode = 'no_data_found';
  end if;
  if d.status::text <> 'approved' then
    raise exception 'passport % is %, only a passport approved by a compliance officer can be published', p_passport, d.status
      using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.factory_members m
                  where m.user_id = p_actor and m.factory_id = d.factory_id
                    and (m.role = 'factory_admin' or 'factory_admin' = any (m.extra_roles))
                    and (m.valid_until is null or m.valid_until > now())) then
    raise exception 'only a factory_admin can publish passports' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.signing_keys k where k.key_id = p_key_id and k.retired_at is null) then
    raise exception 'unknown or retired signing key %', p_key_id using errcode = 'check_violation';
  end if;
  if (p_payload - 'passport') is distinct from d.payload then
    raise exception 'signed payload does not match the approved passport' using errcode = 'check_violation';
  end if;

  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.publishing', 'on', true);
  select * into prev from public.passports where order_id = d.order_id and status = 'published' for update;
  if found then
    update public.passports
       set status = 'superseded', superseded_by = d.id,
           superseded_reason = coalesce(nullif(trim(p_reason), ''), format('replaced by version %s', d.version))
     where id = prev.id;
  end if;
  update public.passports
     set status = 'published', payload = p_payload, sha256 = p_sha256, signature = p_signature,
         key_id = p_key_id, public_slug = p_slug, published_at = p_published_at, published_by = p_actor
   where id = d.id
  returning * into p;
  perform set_config('app.publishing', 'off', true);
  return p;
end;
$$;

revoke execute on function public.check_plausibility, public.submit_passport_for_review, public.review_passport from public, anon;
grant execute on function public.check_plausibility, public.submit_passport_for_review, public.review_passport to authenticated, service_role;
revoke execute on function public.publish_passport from public, anon, authenticated;
grant execute on function public.publish_passport to service_role;

-- ---------------------------------------------------------------------------
-- Buyers see only the fields the factory shares
-- ---------------------------------------------------------------------------
alter table public.buyer_access add column share_fields text[] not null
  default array['emissions', 'energy_by_source', 'breakdown', 'data_quality', 'emission_factors', 'period', 'factory', 'warnings'];
alter table public.buyer_access add constraint buyer_access_share_fields_known check (
  share_fields <@ array['emissions', 'energy_by_source', 'breakdown', 'data_quality', 'emission_factors', 'period', 'factory',
                        'warnings', 'allocations']);
grant update (share_fields) on public.buyer_access to authenticated;

-- buyers no longer read passport rows directly; they use buyer_passport()
drop policy if exists "buyers read shared passports" on public.passports;

create or replace function public.buyer_passport(p_order uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'order_id', p.order_id, 'version', p.version, 'status', p.status, 'published_at', p.published_at,
    'sha256', p.sha256, 'signature', p.signature, 'key_id', p.key_id, 'public_slug', p.public_slug,
    'share_fields', to_jsonb(a.share_fields),
    -- always: what the passport is about; the rest only when the factory ticked it
    'payload', (select jsonb_object_agg(k, v) from jsonb_each(p.payload) e(k, v)
                 where k in ('schema', 'method_version', 'provenance_version', 'order', 'passport') or k = any (a.share_fields)))
    from public.passports p
    join public.buyer_access a on a.order_id = p.order_id and a.revoked_at is null
    join public.buyer_org_members m on m.buyer_org_id = a.buyer_org_id and m.user_id = auth.uid()
   where p.order_id = p_order and p.status = 'published'
   limit 1;
$$;
revoke execute on function public.buyer_passport from public, anon;
grant execute on function public.buyer_passport to authenticated, service_role;
