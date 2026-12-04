-- Emissions engine: energy x stored factor, always calculated, never predicted.
-- Every emissions_hourly row records the factor_id it used.

alter table public.emissions_hourly
  add column bill_id uuid references public.bills (id) on delete cascade;
create index emissions_hourly_bill_idx on public.emissions_hourly (bill_id) where bill_id is not null;

-- Factor valid for a factory-local day. Falls back to a 'GLOBAL' row when the
-- country has none.
create or replace function public.factor_for(p_country text, p_source public.energy_source, p_unit text, p_day date)
returns public.emission_factors
language sql stable set search_path = ''
as $$
  select ef.* from public.emission_factors ef
   where ef.country in (p_country, 'GLOBAL')
     and ef.energy_source = p_source and ef.unit = p_unit and ef.valid_from <= p_day
   order by (ef.country = p_country) desc, ef.valid_from desc
   limit 1;
$$;

-- ---------------------------------------------------------------------------
-- rollup_hourly: rebuild meter-based rows for [p_from, p_to), optionally one factory.
-- Idempotent: deletes then inserts, so late or corrected readings are picked up.
-- ---------------------------------------------------------------------------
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
     energy_raw, energy_filled, energy_estimated, kg_co2e, factor_id)
  select a.factory_id, a.line_id, a.hour, a.energy_source, 'meter', a.unit, a.energy,
         a.e_raw, a.e_filled, a.e_est, a.energy * f.kg_co2e_per_unit, f.id
    from (
      select m.factory_id, m.line_id, date_trunc('hour', r.ts) as hour, m.energy_source, m.unit,
             sum(r.value) as energy,
             coalesce(sum(r.value) filter (where r.quality = 'raw'), 0)       as e_raw,
             coalesce(sum(r.value) filter (where r.quality = 'filled'), 0)    as e_filled,
             coalesce(sum(r.value) filter (where r.quality = 'estimated'), 0) as e_est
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

-- ---------------------------------------------------------------------------
-- rollup_bill: spread an approved bill across its days by production
-- (pieces), then evenly across each day's hours. Only for energy sources the
-- factory does not meter in that period. Rows are marked estimated.
-- ---------------------------------------------------------------------------
create or replace function public.rollup_bill(p_bill uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  b  public.bills;
  fa public.factories;
  metered boolean;
  total_pieces numeric;
  n_days integer;
  n integer;
begin
  select * into b from public.bills where id = p_bill;
  if not found then
    raise exception 'bill % not found', p_bill;
  end if;

  delete from public.emissions_hourly where bill_id = p_bill;
  if b.status <> 'approved' then
    return 0;
  end if;

  select * into fa from public.factories where id = b.factory_id;

  select exists (
    select 1 from public.readings r join public.meters m on m.id = r.meter_id
     where m.factory_id = b.factory_id and m.energy_source = b.energy_source
       and r.ts >= (b.period_start::timestamp at time zone fa.timezone)
       and r.ts <  ((b.period_end + 1)::timestamp at time zone fa.timezone)
  ) into metered;
  if metered then
    return 0;   -- meters are the better source; the bill is kept for reconciliation
  end if;

  n_days := b.period_end - b.period_start + 1;
  select coalesce(sum(pl.pieces), 0) into total_pieces
    from public.production_logs pl
   where pl.factory_id = b.factory_id and pl.date between b.period_start and b.period_end;

  insert into public.emissions_hourly
    (factory_id, line_id, hour, energy_source, basis, unit, energy,
     energy_raw, energy_filled, energy_estimated, kg_co2e, factor_id, bill_id)
  select b.factory_id, null, h.hour, b.energy_source, 'bill', b.unit, h.energy,
         0, 0, h.energy, h.energy * f.kg_co2e_per_unit, f.id, b.id
    from (
      select d.day,
             (d.day::timestamp at time zone fa.timezone) + make_interval(hours => hh) as hour,
             b.quantity * (case when total_pieces > 0 then coalesce(p.pieces, 0) / total_pieces
                                else 1.0 / n_days end) / 24.0 as energy
        from generate_series(b.period_start, b.period_end, interval '1 day') as d0(ts)
        cross join lateral (select d0.ts::date as day) d
        left join lateral (select sum(pl.pieces)::numeric as pieces from public.production_logs pl
                            where pl.factory_id = b.factory_id and pl.date = d.day) p on true
        cross join generate_series(0, 23) as hh
    ) h
    left join lateral public.factor_for(fa.country, b.energy_source, b.unit, h.day) f on f.id is not null
   where h.energy > 0;

  get diagnostics n = row_count;
  return n;
end;
$$;

-- Approving (or un-approving) a bill re-spreads it.
create or replace function public.on_bill_status()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'approved' then
    if exists (select 1 from public.bills o
                where o.factory_id = new.factory_id and o.id <> new.id and o.status = 'approved'
                  and o.energy_source = new.energy_source
                  and daterange(o.period_start, o.period_end, '[]') && daterange(new.period_start, new.period_end, '[]')) then
      raise exception 'an approved % bill already covers part of % to %', new.energy_source, new.period_start, new.period_end
        using errcode = 'exclusion_violation';
    end if;
    new.reviewed_by := coalesce(public.current_actor(), new.reviewed_by);
    new.reviewed_at := now();
  elsif tg_op = 'UPDATE' and old.status = 'approved' then
    new.reviewed_by := coalesce(public.current_actor(), new.reviewed_by);
    new.reviewed_at := now();
  end if;
  return new;
end;
$$;

create or replace function public.after_bill_status()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'approved' or (tg_op = 'UPDATE' and old.status = 'approved') then
    perform public.rollup_bill(new.id);
  end if;
  return null;
end;
$$;

create trigger bills_status_before before insert or update of status, quantity, period_start, period_end, energy_source, unit
  on public.bills for each row execute function public.on_bill_status();
create trigger bills_status_after after insert or update of status, quantity, period_start, period_end, energy_source, unit
  on public.bills for each row execute function public.after_bill_status();

-- ---------------------------------------------------------------------------
-- recompute_day: rebuild one factory-local day (late data or factor change).
-- ---------------------------------------------------------------------------
create or replace function public.recompute_day(p_factory uuid, p_day date)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  fa public.factories;
  n integer;
  b record;
begin
  select * into fa from public.factories where id = p_factory;
  if not found then
    raise exception 'factory % not found', p_factory;
  end if;
  if auth.uid() is not null and not public.is_member(p_factory, array['factory_admin', 'energy_manager']) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;

  n := public.rollup_hourly(p_day::timestamp at time zone fa.timezone,
                            (p_day + 1)::timestamp at time zone fa.timezone, p_factory);
  for b in select id from public.bills
            where factory_id = p_factory and status = 'approved'
              and p_day between period_start and period_end loop
    n := n + public.rollup_bill(b.id);
  end loop;
  return n;
end;
$$;

-- A new factor version recomputes every affected factory from its valid_from.
create or replace function public.on_new_factor()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  f record;
  d date;
begin
  for f in select distinct m.factory_id, fa.timezone
             from public.meters m join public.factories fa on fa.id = m.factory_id
            where m.energy_source = new.energy_source and m.unit = new.unit
              and (fa.country = new.country or new.country = 'GLOBAL') loop
    perform public.rollup_hourly(new.valid_from::timestamp at time zone f.timezone, now(), f.factory_id);
  end loop;
  for f in select b.id from public.bills b join public.factories fa on fa.id = b.factory_id
            where b.status = 'approved' and b.energy_source = new.energy_source and b.unit = new.unit
              and b.period_end >= new.valid_from and (fa.country = new.country or new.country = 'GLOBAL') loop
    perform public.rollup_bill(f.id);
  end loop;
  return null;
end;
$$;

create trigger emission_factors_recompute after insert on public.emission_factors
  for each row execute function public.on_new_factor();

-- ---------------------------------------------------------------------------
-- Recommendation status workflow
-- ---------------------------------------------------------------------------
create or replace function public.on_recommendation_status()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if old.status <> 'open' then
      raise exception 'only open recommendations can change status' using errcode = 'check_violation';
    end if;
    if new.status = 'rejected' and coalesce(trim(new.status_reason), '') = '' then
      raise exception 'rejecting a recommendation needs a reason' using errcode = 'check_violation';
    end if;
    new.status_changed_by := public.current_actor();
    new.status_changed_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger recommendations_status before update on public.recommendations
  for each row execute function public.on_recommendation_status();

-- ---------------------------------------------------------------------------
-- Daily heartbeat: alert admins about active meters silent for 24 hours.
-- ---------------------------------------------------------------------------
create or replace function public.check_meter_heartbeat()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare n integer;
begin
  update public.alerts a set resolved_at = now()
   where a.kind = 'meter_silent' and a.resolved_at is null
     and exists (select 1 from public.readings r where r.meter_id = a.meter_id and r.ts > now() - interval '24 hours');

  insert into public.alerts (factory_id, kind, meter_id, message)
  select m.factory_id, 'meter_silent', m.id,
         format('Meter "%s" has sent no data in the last 24 hours', m.name)
    from public.meters m
   where m.active
     and not exists (select 1 from public.readings r where r.meter_id = m.id and r.ts > now() - interval '24 hours')
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke execute on function public.rollup_hourly, public.rollup_bill, public.check_meter_heartbeat,
  public.on_bill_status, public.after_bill_status, public.on_new_factor from public, anon, authenticated;
revoke execute on function public.recompute_day from public, anon;
grant execute on function public.recompute_day to authenticated;
grant execute on function public.rollup_hourly, public.rollup_bill, public.check_meter_heartbeat, public.recompute_day to service_role;
