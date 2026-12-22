-- Emissions engine: hand-checked roll-up, late data, bills, factor versions.
\set ON_ERROR_STOP on
\echo '02_emissions: roll-up, recompute, bills, factor versions'

select public.rollup_hourly('2026-11-01 04:00+00', '2026-11-01 06:00+00');

do $$ declare r public.emissions_hourly; begin
  select * into r from public.emissions_hourly
   where line_id = '10000000-0000-4000-8000-000000000002' and hour = '2026-11-01 04:00+00';
  -- 60 minutes x 2.0 kWh; minutes 50-59 are 'filled'
  assert r.energy = 120, format('hour energy 120, got %s', r.energy);
  assert r.energy_raw = 100 and r.energy_filled = 20 and r.energy_estimated = 0, 'quality split 100/20/0';
  assert abs(r.kg_co2e - 120 * 0.62) < 1e-9, format('kg = 120 x 0.62, got %s', r.kg_co2e);
  assert r.factor_id = 'e0000000-0000-4000-8000-000000000001', 'factor id recorded';
  assert r.basis = 'meter' and r.unit = 'kWh', 'basis and unit';
  assert (select count(*) from public.emissions_hourly) = 3, 'two A hours + one B hour';
  assert (select energy from public.emissions_hourly where line_id = '10000000-0000-4000-8000-0000000000b1') = 60, 'factory B rolled up too';
end $$;

-- idempotent
select public.rollup_hourly('2026-11-01 04:00+00', '2026-11-01 06:00+00');
do $$ begin
  assert (select count(*) from public.emissions_hourly) = 3, 'roll-up is idempotent';
end $$;

-- late data for 06:00 UTC arrives; recompute that Dhaka day for factory A only
insert into public.readings (meter_id, ts, value)
select '20000000-0000-4000-8000-000000000002', ts, 1.0
  from generate_series('2026-11-01 06:00+00'::timestamptz, '2026-11-01 06:59+00', interval '1 minute') ts;
insert into public.readings (meter_id, ts, value) values ('20000000-0000-4000-8000-000000000002', '2026-11-01 04:30+00', 0)
  on conflict (meter_id, ts) do update set value = excluded.value;   -- a corrected reading
select public.recompute_day('f0000000-0000-4000-8000-000000000001', '2026-11-01');
do $$ begin
  assert (select count(*) from public.emissions_hourly where factory_id = 'f0000000-0000-4000-8000-000000000001') = 3,
    'late hour added';
  assert (select energy from public.emissions_hourly where line_id = '10000000-0000-4000-8000-000000000002'
           and hour = '2026-11-01 04:00+00') = 118, 'corrected reading picked up (120 - 2)';
  assert (select energy from public.emissions_hourly where line_id = '10000000-0000-4000-8000-000000000002'
           and hour = '2026-11-01 06:00+00') = 60, 'late hour = 60 kWh';
end $$;

-- a monthly gas bill for a factory without gas readings is spread by production
insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours) values
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', '2026-11-01', 'A', 300, 10),
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', '2026-11-02', 'A', 100, 10);
insert into public.bills (id, factory_id, provider, period_start, period_end, energy_source, quantity, unit, cost_bdt, status)
values ('99000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'Titas',
        '2026-11-01', '2026-11-30', 'natural_gas', 3000, 'm3', 90000, 'pending_review');
do $$ begin
  assert (select count(*) from public.emissions_hourly where basis = 'bill') = 0, 'pending bill not spread';
end $$;
update public.bills set status = 'approved' where id = '99000000-0000-4000-8000-000000000001';
do $$ begin
  assert (select count(*) from public.emissions_hourly where basis = 'bill') = 48, 'two production days x 24 hours';
  assert abs((select sum(energy) from public.emissions_hourly where basis = 'bill') - 3000) < 1e-6, 'bill total preserved';
  assert abs((select sum(energy) from public.emissions_hourly where basis = 'bill'
               and hour >= '2026-10-31 18:00+00' and hour < '2026-11-01 18:00+00') - 2250) < 1e-6, '75% on the 300-piece day';
  assert (select bool_and(energy_estimated = energy and energy_raw = 0) from public.emissions_hourly where basis = 'bill'),
    'bill rows are estimated';
  -- the gas factor in force: verified IPCC values x assumed density (migration 20261221000001)
  assert abs((select sum(kg_co2e) from public.emissions_hourly where basis = 'bill') - 3000 * 56100 * 48.0 / 1e6 * 0.68) < 1e-6,
    'gas factor applied';
  assert (select reviewed_at from public.bills where id = '99000000-0000-4000-8000-000000000001') is not null, 'review stamped';
end $$;

-- an overlapping approved bill of the same source is refused
do $$ declare ok boolean := false; begin
  begin
    insert into public.bills (factory_id, period_start, period_end, energy_source, quantity, unit, status)
    values ('f0000000-0000-4000-8000-000000000001', '2026-11-15', '2026-12-14', 'natural_gas', 10, 'm3', 'approved');
  exception when exclusion_violation then ok := true; end;
  assert ok, 'overlapping bill rejected';
end $$;

-- an electricity bill for a metered period is kept for reconciliation only
insert into public.bills (factory_id, period_start, period_end, energy_source, quantity, unit, status)
values ('f0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30', 'grid_electricity', 50000, 'kWh', 'approved');
do $$ begin
  assert (select count(*) from public.emissions_hourly where basis = 'bill' and energy_source = 'grid_electricity') = 0,
    'metered source is not double counted';
end $$;

-- un-approving removes the spread rows
update public.bills set status = 'rejected' where id = '99000000-0000-4000-8000-000000000001';
do $$ begin
  assert (select count(*) from public.emissions_hourly where bill_id = '99000000-0000-4000-8000-000000000001') = 0,
    'rejected bill removed from emissions';
end $$;

-- a new factor version recomputes from its valid_from; older hours keep the old factor
insert into public.emission_factors (id, country, energy_source, kg_co2e_per_unit, unit, year, valid_from, source_name)
values ('e0000000-0000-4000-8000-0000000000ff', 'BD', 'grid_electricity', 0.70, 'kWh', 2027, '2026-11-01', 'test factor v2');
do $$ declare r public.emissions_hourly; begin
  select * into r from public.emissions_hourly
   where line_id = '10000000-0000-4000-8000-000000000002' and hour = '2026-11-01 06:00+00';
  assert r.factor_id = 'e0000000-0000-4000-8000-0000000000ff', 'new factor used from valid_from';
  assert abs(r.kg_co2e - 60 * 0.70) < 1e-9, 'kg recomputed with new factor';
  -- 04:00 UTC on 1 Nov is 10:00 Dhaka on 1 Nov, also covered
  select * into r from public.emissions_hourly
   where line_id = '10000000-0000-4000-8000-000000000002' and hour = '2026-11-01 04:00+00';
  assert r.factor_id = 'e0000000-0000-4000-8000-0000000000ff', 'same-day hour uses new factor';
end $$;
do $$ declare ok boolean := false; begin
  begin
    update public.emission_factors set kg_co2e_per_unit = 0.1 where id = 'e0000000-0000-4000-8000-000000000001';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'factors are never edited in place';
end $$;

-- heartbeat: every seeded meter except the ones with recent data raises an alert
select public.check_meter_heartbeat();
do $$ begin
  assert (select count(*) from public.alerts where kind = 'meter_silent') = 10, 'one alert per silent meter (9 A + 1 B)';
  perform public.check_meter_heartbeat();
  assert (select count(*) from public.alerts where kind = 'meter_silent') = 10, 'alerts are not duplicated';
end $$;

\echo '02_emissions: ok'
rollback;
