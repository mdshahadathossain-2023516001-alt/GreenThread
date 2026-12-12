-- BERC retail tariffs (notification 28.01.0000.012.04.003.26.2521, BERC order 2026/22):
-- the five seeded industrial classes carry exactly the published values; new columns
-- and factory fields are constrained.
\set ON_ERROR_STOP on
\echo '16_tariffs: seeded BERC classes, factory tariff fields'

do $$
declare
  ref constant text := 'BERC retail electricity tariff notification no. 28.01.0000.012.04.003.26.2521, dated 3 June 2026 '
                       '(BERC order 2026/22), effective from the June 2026 bill month';
  r record;
  n int := 0;
begin
  for r in
    select * from (values
      ('LT-C1', '230/400 V', 0::numeric, 80::numeric, 12.73::numeric, 11.45::numeric, 15.27::numeric, 48.00::numeric, 'sanctioned_load'),
      ('MT-3', '11 kV', 50, 5000, 12.85, 11.56, 16.06, 90.00, 'sanctioned_load'),
      ('HT-3', '33 kV', 5000, 30000, 12.75, 11.47, 15.93, 90.00, 'max_of_recorded_and_80pct_sanctioned'),
      ('EHT-1', '132/230 kV', 20000, 140000, 12.66, 11.39, 15.82, 90.00, 'max_of_recorded_and_80pct_sanctioned'),
      ('EHT-2', '132/230 kV', 140000, null, 12.61, 11.35, 15.76, 90.00, 'max_of_recorded_and_80pct_sanctioned')
    ) v(cls, volt, lo, hi, flat, off, peak, demand, basis)
  loop
    assert exists (
      select 1 from public.tariff_templates t
       where t.class_code = r.cls and t.voltage_level = r.volt and t.min_load_kw = r.lo
         and t.max_load_kw is not distinct from r.hi and t.flat_rate = r.flat and t.offpeak_rate = r.off
         and t.peak_rate = r.peak and t.demand_charge = r.demand and t.demand_basis = r.basis
         and t.effective_from = '2026-06-01' and t.peak_start = '17:00' and t.peak_end = '23:00'
         and t.source_reference = ref and t.source_url is null), format('%s row does not match the notification', r.cls);
    n := n + 1;
  end loop;
  assert n = 5;
  assert (select count(*) from public.tariff_templates where effective_from = '2026-06-01') = 5, 'exactly five 2026 rows';
  assert (select count(*) from public.tariff_templates where source_reference is null and source_url is null) = 0,
    'every row cites its source';

  -- the demo factory is MT-3 with a sanctioned load above its simulated peak
  assert (select tariff_class = 'MT-3' and rate_mode = 'tou' and sanctioned_load_kw = 300 from public.factories
           where id = 'f0000000-0000-4000-8000-000000000001'), 'demo factory is MT-3';
end $$;

-- constraints
do $$ declare ok boolean; begin
  ok := false;
  begin
    insert into public.tariff_templates (name, customer_class, class_code, peak_start, peak_end, peak_rate, offpeak_rate,
                                         demand_basis, effective_from, source_reference)
    values ('x', 'X-1', 'X-1', '17:00', '23:00', 1, 1, 'whatever_is_highest', '2026-06-01', 'test');
  exception when check_violation then ok := true; end;
  assert ok, 'demand_basis allows only the two BERC bases';
  ok := false;
  begin
    insert into public.tariff_templates (name, customer_class, class_code, peak_start, peak_end, peak_rate, offpeak_rate,
                                         effective_from)
    values ('x', 'X-2', 'X-2', '17:00', '23:00', 1, 1, '2026-06-01');
  exception when check_violation then ok := true; end;
  assert ok, 'a template must cite its source';
  ok := false;
  begin
    update public.factories set rate_mode = 'monthly' where id = 'f0000000-0000-4000-8000-000000000001';
  exception when check_violation then ok := true; end;
  assert ok, 'rate_mode is tou or flat';
  ok := false;
  begin
    update public.factories set sanctioned_load_kw = 0 where id = 'f0000000-0000-4000-8000-000000000001';
  exception when check_violation then ok := true; end;
  assert ok, 'sanctioned load is positive';
end $$;

-- effective_tariffs carries the template's flat rate and demand basis
insert into public.tariffs (factory_id, name, template_id, peak_start, peak_end, peak_bdt_per_kwh, offpeak_bdt_per_kwh,
                            demand_charge_bdt_per_kw, valid_from)
select 'f0000000-0000-4000-8000-000000000002', 'B on HT-3', id, null, null, null, null, null, '2026-06-01'
  from public.tariff_templates where class_code = 'HT-3';
do $$ begin
  assert (select flat_bdt_per_kwh = 12.75 and demand_basis = 'max_of_recorded_and_80pct_sanctioned' and peak_bdt_per_kwh = 15.93
            and template_class_code = 'HT-3' from public.effective_tariffs
           where factory_id = 'f0000000-0000-4000-8000-000000000002' and name = 'B on HT-3'), 'view exposes class rules';
end $$;

-- allowed: any signed-in user reads the templates; blocked: users cannot change them
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  assert (select count(*) from public.tariff_templates where effective_from = '2026-06-01') = 5, 'readable';
  begin
    update public.tariff_templates set peak_rate = 1 where class_code = 'MT-3';
    ok := not found;
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'templates are read-only for users';
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
\echo '16_tariffs: ok'
