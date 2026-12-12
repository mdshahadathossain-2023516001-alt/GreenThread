-- Allocation: two orders sum correctly with unallocated output (hand-checked).
\set ON_ERROR_STOP on
\echo '03_allocation: order footprints and the 100% check'

-- 2 hours on 10 Nov 2026 (08:00-10:00 Dhaka)
insert into public.readings (meter_id, ts, value)
select m.meter_id::uuid, ts, m.v
  from (values ('20000000-0000-4000-8000-000000000002', 1.0),    -- Sewing 1: 120 kWh
               ('20000000-0000-4000-8000-000000000003', 0.5),    -- Sewing 2: 60 kWh
               ('20000000-0000-4000-8000-000000000006', 0.25),   -- compressor (utility line): 30 kWh
               ('20000000-0000-4000-8000-000000000008', 0.25))   -- lighting (no line): 30 kWh
       as m(meter_id, v)
 cross join generate_series('2026-11-10 02:00+00'::timestamptz, '2026-11-10 03:59+00', interval '1 minute') ts;
select public.rollup_hourly('2026-11-10 02:00+00', '2026-11-10 04:00+00');

insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours) values
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2026-11-10', 'A', 1000, 10),
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', '2026-11-10', 'A', 1000, 10);

insert into public.orders (id, factory_id, po_number, product, pieces, start_date, end_date) values
  ('00000000-0000-4000-8000-0000000000c1', 'f0000000-0000-4000-8000-000000000001', 'T-1', 'Tee', 500, '2026-11-10', '2026-11-10'),
  ('00000000-0000-4000-8000-0000000000c2', 'f0000000-0000-4000-8000-000000000001', 'T-2', 'Polo', 300, '2026-11-10', '2026-11-10');

-- allocate as the merchandiser (exercises the permission check)
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
select public.set_order_allocations('00000000-0000-4000-8000-0000000000c1', '[
  {"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2026-11-10T02:00:00Z","period_end":"2026-11-10T04:00:00Z","machine_hours":6},
  {"line_id":"10000000-0000-4000-8000-000000000003","period_start":"2026-11-10T02:00:00Z","period_end":"2026-11-10T04:00:00Z","machine_hours":2}]');
select public.set_order_allocations('00000000-0000-4000-8000-0000000000c2', '[
  {"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2026-11-10T02:00:00Z","period_end":"2026-11-10T04:00:00Z","machine_hours":4}]');
reset role;

do $$ declare p jsonb; begin
  select payload into p from public.passports where order_id = '00000000-0000-4000-8000-0000000000c1' and status = 'draft';
  -- Sewing 1: 74.4 kg x 6/10 = 44.64; Sewing 2: 37.2 x 2/10 = 7.44; shared 37.2 x 500/2000 = 9.3
  assert abs(public.pv_value(p #> '{emissions,kg_co2e_lines}') - 52.08) < 1e-4, format('lines 52.08, got %s', p #>> '{emissions,kg_co2e_lines}');
  assert abs(public.pv_value(p #> '{emissions,kg_co2e_shared}') - 9.3) < 1e-4, 'shared 9.3';
  assert abs(public.pv_value(p #> '{emissions,kg_co2e_total}') - 61.38) < 1e-4, 'total 61.38';
  assert abs(public.pv_value(p #> '{emissions,kg_co2e_per_piece}') - 0.12276) < 1e-6, 'per piece 0.12276';
  assert (p #>> '{data_quality,score}')::numeric = 100, 'all metered => score 100';
  assert jsonb_array_length(p -> 'emission_factors') = 1, 'one factor used';
  assert jsonb_array_length(p -> 'warnings') = 0, format('no warnings, got %s', p -> 'warnings');
  assert public.pv_value(p #> '{energy_by_source,0,energy}') = 0.6 * 120 + 0.2 * 60 + 0.25 * 60, 'energy by source';

  select payload into p from public.passports where order_id = '00000000-0000-4000-8000-0000000000c2' and status = 'draft';
  assert abs(public.pv_value(p #> '{emissions,kg_co2e_total}') - 35.34) < 1e-4, 'order 2 total 35.34';
end $$;

-- the 100% check: factory 148.8 kg = 61.38 + 35.34 + 52.08 unallocated
do $$ declare t record; s record; l1 record; begin
  select * into t from public.allocation_check('f0000000-0000-4000-8000-000000000001', '2026-11-10 02:00+00', '2026-11-10 04:00+00')
   where bucket = 'total';
  assert abs(t.factory_kg - 148.8) < 1e-6, format('factory total 148.8, got %s', t.factory_kg);
  assert abs(t.allocated_kg - (61.38 + 35.34)) < 1e-6, format('allocated 96.72, got %s', t.allocated_kg);
  assert abs(t.unallocated_kg - 52.08) < 1e-6, 'unallocated 52.08';
  assert t.ok, 'total row ok';
  assert (select bool_and(ok) from public.allocation_check('f0000000-0000-4000-8000-000000000001',
            '2026-11-10 02:00+00', '2026-11-10 04:00+00')), 'every bucket ok';
  select * into l1 from public.allocation_check('f0000000-0000-4000-8000-000000000001', '2026-11-10 02:00+00', '2026-11-10 04:00+00')
   where line_id = '10000000-0000-4000-8000-000000000002';
  assert abs(l1.allocated_pct - 100) < 1e-9, 'Sewing 1 fully allocated';
  select * into s from public.allocation_check('f0000000-0000-4000-8000-000000000001', '2026-11-10 02:00+00', '2026-11-10 04:00+00')
   where bucket = 'shared';
  assert abs(s.allocated_pct - 40) < 1e-9, 'shared loads 40% allocated (800 of 2000 pieces)';
end $$;

-- a third order that over-books Sewing 1 is caught
insert into public.orders (id, factory_id, po_number, product, pieces, start_date, end_date) values
  ('00000000-0000-4000-8000-0000000000c3', 'f0000000-0000-4000-8000-000000000001', 'T-3', 'Hoodie', 100, '2026-11-10', '2026-11-10');
select public.set_order_allocations('00000000-0000-4000-8000-0000000000c3', '[
  {"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2026-11-10T02:00:00Z","period_end":"2026-11-10T04:00:00Z","machine_hours":5}]');
do $$ begin
  assert not (select ok from public.allocation_check('f0000000-0000-4000-8000-000000000001', '2026-11-10 02:00+00', '2026-11-10 04:00+00')
               where line_id = '10000000-0000-4000-8000-000000000002'), 'over-allocated line flagged';
end $$;

-- re-allocating refreshes the same draft instead of creating versions
select public.allocate_order('00000000-0000-4000-8000-0000000000c1');
do $$ begin
  assert (select count(*) from public.passports where order_id = '00000000-0000-4000-8000-0000000000c1') = 1, 'one draft per order';
end $$;

-- energy manager may not allocate
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  begin
    perform public.allocate_order('00000000-0000-4000-8000-0000000000c1');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'energy manager cannot allocate';
end $$;
reset role;

\echo '03_allocation: ok'
rollback;
