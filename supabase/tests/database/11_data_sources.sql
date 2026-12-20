-- Plan 3 phase F: simulated quality, fuel properties, derived factors, tariff templates,
-- machine readings and simulated events.
\set ON_ERROR_STOP on
\echo '11_data_sources: simulated energy, fuel factors, tariff templates, RLS'

-- simulated readings land in their own column
insert into public.readings (meter_id, ts, value, quality) values
  ('20000000-0000-4000-8000-000000000002', '2026-11-02 04:00+00', 10, 'simulated'),
  ('20000000-0000-4000-8000-000000000002', '2026-11-02 04:30+00', 5, 'raw');
select public.rollup_hourly('2026-11-02 04:00+00', '2026-11-02 05:00+00');
do $$ declare r record; begin
  select * into r from public.emissions_hourly where hour = '2026-11-02 04:00+00' and basis = 'meter'
     and line_id = '10000000-0000-4000-8000-000000000002';
  assert r.energy = 15 and r.energy_simulated = 10 and r.energy_raw = 5, format('simulated split %s', row_to_json(r));
end $$;

-- per-unit factor derivation needs every input; result verified only if all inputs are
do $$ declare ok boolean := false; f public.emission_factors; begin
  begin
    perform public.derive_fuel_factor('BD', 'lpg', 'L');
  exception when check_violation then ok := true; end;
  assert ok, 'refuses without a per-TJ factor, calorific value and density (LPG has none)';
  -- a measured diesel density (fixture): every input verified gives a verified, not estimated, factor
  insert into public.fuel_properties (fuel, property, value, unit, source_name, verified, status, valid_from)
    values ('diesel', 'density', 0.835, 'kg/L', 'test fixture', true, 'verified', '2026-01-01');
  f := public.derive_fuel_factor('BD', 'diesel', 'L', '2026-12-01');
  assert abs(f.kg_co2e_per_unit - 74100 * 43.0 / 1e6 * 0.835) < 1e-6, format('derived %s', f.kg_co2e_per_unit);
  assert f.verified and not f.estimated, 'verified inputs give a verified factor';
  assert (public.factor_for('BD', 'diesel', 'L', '2026-12-02')).id = f.id, 'new version is used from its valid_from';
end $$;

-- tariff templates and the effective tariff (factory override wins)
insert into public.tariff_templates (id, name, customer_class, peak_start, peak_end, peak_rate, offpeak_rate, demand_charge,
                                     effective_from, source_url)
  values ('7c000000-0000-4000-8000-000000000001', 'Test template', 'TEST', '17:00', '23:00', 20, 12, 100,
          '2026-01-01', 'https://example.test/tariff-order');
insert into public.tariffs (factory_id, name, template_id, peak_start, peak_end, peak_bdt_per_kwh, offpeak_bdt_per_kwh,
                            demand_charge_bdt_per_kw)
  values ('f0000000-0000-4000-8000-000000000001', 'Uses template', '7c000000-0000-4000-8000-000000000001', null, null, 21.5, null, null);
do $$ declare ok boolean := false; t record; begin
  select * into t from public.effective_tariffs where factory_id = 'f0000000-0000-4000-8000-000000000001' and active;
  assert t.peak_bdt_per_kwh = 21.5 and t.offpeak_bdt_per_kwh = 12 and t.demand_charge_bdt_per_kw = 100
         and t.peak_start = '17:00', format('override + template %s', row_to_json(t));
  begin
    insert into public.tariffs (factory_id, name, peak_start, peak_end, peak_bdt_per_kwh, active)
      values ('f0000000-0000-4000-8000-000000000002', 'No rates', null, null, null, false);
  exception when check_violation then ok := true; end;
  assert ok, 'a tariff needs rates or a template';
end $$;

insert into public.machine_readings (meter_id, factory_id, ts, air_temp_k, process_temp_k, rpm, torque_nm, tool_wear_min)
  values ('20000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', '2026-11-02 04:00+00', 300, 310, 1500, 40, 10);
insert into public.simulated_events (factory_id, kind, source, start_ts, end_ts)
  values ('f0000000-0000-4000-8000-000000000001', 'compressor_air_leak', 'test', '2026-11-02 04:00+00', '2026-11-02 08:00+00');

-- allowed: energy manager reads machine readings, events, templates and fuel properties
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  assert (select count(*) from public.machine_readings) = 1, 'energy manager reads machine readings';
  assert (select count(*) from public.simulated_events) = 1, 'members read simulated events';
  assert (select count(*) from public.tariff_templates where customer_class = 'TEST') = 1, 'templates readable';
  assert (select count(*) from public.tariff_templates where class_code is not null) = 5, 'seeded BERC classes readable';
  begin
    insert into public.tariff_templates (name, customer_class, peak_start, peak_end, peak_rate, offpeak_rate, effective_from, source_url)
      values ('x', 'X', '17:00', '23:00', 1, 1, '2026-01-01', 'https://x');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'only the team enters templates';
end $$;
reset role;

-- blocked: merchandiser and factory B
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
do $$ begin assert (select count(*) from public.machine_readings) = 0, 'merchandiser blocked'; end $$;
reset role;
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.simulated_events) = 0, 'factory B sees no events of A';
  assert (select count(*) from public.effective_tariffs) = 0, 'or tariffs of A';
end $$;
reset role;

-- anyone (even signed out) can read fuel properties, like emission factors
set local role anon;
do $$ begin assert (select count(*) from public.fuel_properties) >= 4, 'public reference data'; end $$;
reset role;
\echo '11_data_sources: ok'
