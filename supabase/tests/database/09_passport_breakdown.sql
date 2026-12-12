-- Draft passports carry a by-line-and-source breakdown that sums to the order total.
\set ON_ERROR_STOP on
\echo '09_passport_breakdown: breakdown in drafts, readers'

select public.rollup_hourly('2026-11-01 04:00+00', '2026-11-01 06:00+00');
insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours) values
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2026-11-01', 'A', 1000, 10);
insert into public.orders (id, factory_id, po_number, product, pieces, start_date, end_date) values
  ('00000000-0000-4000-8000-0000000000c9', 'f0000000-0000-4000-8000-000000000001', 'PO-BRK', 'Tee', 500, '2026-11-01', '2026-11-01');
select public.set_order_allocations('00000000-0000-4000-8000-0000000000c9',
  '[{"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2026-11-01 04:00+00","period_end":"2026-11-01 06:00+00","machine_hours":5}]');

-- allowed: the merchandiser reads the draft with its breakdown
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
do $$ declare p jsonb; begin
  select payload into p from public.passports where order_id = '00000000-0000-4000-8000-0000000000c9' and status = 'draft';
  assert jsonb_array_length(p -> 'breakdown') >= 1, 'breakdown present';
  assert abs((select sum(public.pv_value(b -> 'kg_co2e')) from jsonb_array_elements(p -> 'breakdown') b)
             - public.pv_value(p -> 'emissions' -> 'kg_co2e_total')) < 0.001, 'breakdown sums to the order total';
  assert (p -> 'breakdown' -> 0 ->> 'line_name') = 'Sewing 1', 'line named';
end $$;
reset role;

-- blocked: the buyer cannot read the draft (only published, shared passports)
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000007","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.passports where order_id = '00000000-0000-4000-8000-0000000000c9') = 0, 'buyer blocked';
end $$;
reset role;
\echo '09_passport_breakdown: ok'
