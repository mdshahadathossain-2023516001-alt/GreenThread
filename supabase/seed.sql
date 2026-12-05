-- Demo data: one factory with lines, meters, emission factors, benchmarks and
-- material factors. Minute readings and production logs come from
-- scripts/seed_readings.py (90 days of synthetic data).
--
-- Fixed UUIDs keep the seed deterministic so scripts and tests can refer to them.

-- ---------------------------------------------------------------------------
-- Emission factors (versioned; never updated in place)
-- ---------------------------------------------------------------------------
-- verified = checked against the cited source by a person. Unverified factors are
-- still used (so totals are complete) but passports and the compliance officer see
-- them flagged. Plan 3: no factor or calorific value without a source; a TODO where
-- the source could not be confirmed.
insert into public.emission_factors (id, country, energy_source, kg_co2e_per_unit, unit, year, valid_from,
                                     source_name, source_url, verified, notes) values
  ('e0000000-0000-4000-8000-000000000001', 'BD', 'grid_electricity', 0.62, 'kWh', 2026, '2020-01-01',
   'Bangladesh national grid, 0.62 t CO2 per MWh (GreenThread project decision)', null, true,
   'Team decision (plans 1-3). TODO: record the published national or UNFCCC grid emission factor source in source_url.'),
  ('e0000000-0000-4000-8000-000000000002', 'BD', 'natural_gas', 1.98, 'm3', 2026, '2020-01-01',
   'IPCC 2006 default 56.1 t CO2/TJ x NCV 35.3 MJ/m3 (Titas pipeline gas)',
   'https://www.ipcc-nggip.iges.or.jp/public/2006gl/vol2.html', false,
   'TODO: the 35.3 MJ/m3 calorific value is not confirmed. Enter the Titas gas analysis in fuel_properties and run derive_fuel_factor().'),
  ('e0000000-0000-4000-8000-000000000003', 'GLOBAL', 'diesel', 2.68, 'L', 2026, '2020-01-01',
   'IPCC 2006 default 74.1 t CO2/TJ x NCV 36.2 MJ/L', 'https://www.ipcc-nggip.iges.or.jp/public/2006gl/vol2.html', false,
   'TODO: the 36.2 MJ/L calorific value is not confirmed. Enter diesel density in fuel_properties and run derive_fuel_factor().'),
  ('e0000000-0000-4000-8000-000000000004', 'GLOBAL', 'lpg', 1.51, 'L', 2026, '2020-01-01',
   'IPCC 2006 default 63.1 t CO2/TJ x NCV 23.9 MJ/L', 'https://www.ipcc-nggip.iges.or.jp/public/2006gl/vol2.html', false,
   'TODO: confirm the per-TJ factor and calorific value against IPCC 2006 Vol. 2.'),
  ('e0000000-0000-4000-8000-000000000005', 'GLOBAL', 'solar', 0, 'kWh', 2026, '2020-01-01',
   'On-site solar PV, zero scope 2 emissions', null, true, 'By definition: no combustion on site.'),
  -- IPCC 2006 per-TJ defaults (stationary combustion), the plan-3 basis for gas and diesel
  ('e0000000-0000-4000-8000-000000000006', 'GLOBAL', 'natural_gas', 56100, 'TJ', 2006, '2006-01-01',
   'IPCC 2006 Guidelines, Vol. 2, Ch. 2, Table 2.2: natural gas, stationary combustion, 56,100 kg CO2/TJ',
   'https://www.ipcc-nggip.iges.or.jp/public/2006gl/pdf/2_Volume2/V2_2_Ch2_Stationary_Combustion.pdf', false,
   'TODO: confirm against the cited table; the IPCC site refused automated download when this was seeded.'),
  ('e0000000-0000-4000-8000-000000000007', 'GLOBAL', 'diesel', 74100, 'TJ', 2006, '2006-01-01',
   'IPCC 2006 Guidelines, Vol. 2, Ch. 2, Table 2.2: gas/diesel oil, stationary combustion, 74,100 kg CO2/TJ',
   'https://www.ipcc-nggip.iges.or.jp/public/2006gl/pdf/2_Volume2/V2_2_Ch2_Stationary_Combustion.pdf', false,
   'TODO: confirm against the cited table; the IPCC site refused automated download when this was seeded.')
on conflict do nothing;

-- Calorific values and densities that turn m3 of Titas gas and litres of diesel into TJ.
-- Values are left empty (null) where no source could be confirmed.
insert into public.fuel_properties (fuel, property, value, unit, source_name, source_url, verified, todo) values
  ('natural_gas', 'ncv', 48.0, 'TJ/Gg', 'IPCC 2006 Guidelines, Vol. 2, Ch. 1, Table 1.2 (natural gas NCV)',
   'https://www.ipcc-nggip.iges.or.jp/public/2006gl/pdf/2_Volume2/V2_1_Ch1_Introduction.pdf', false,
   'Confirm against the cited table (automated download was refused). Titas gas may differ from the IPCC default: prefer its own gas analysis.'),
  ('natural_gas', 'density', null, 'kg/m3', 'Titas Gas / Petrobangla gas composition analysis (to be entered)', null, false,
   'Enter the density at the billing reference conditions from Titas or Petrobangla; no confirmed public value was found.'),
  ('diesel', 'ncv', 43.0, 'TJ/Gg', 'IPCC 2006 Guidelines, Vol. 2, Ch. 1, Table 1.2 (gas/diesel oil NCV)',
   'https://www.ipcc-nggip.iges.or.jp/public/2006gl/pdf/2_Volume2/V2_1_Ch1_Introduction.pdf', false,
   'Confirm against the cited table (automated download was refused).'),
  ('diesel', 'density', null, 'kg/L', 'Bangladesh diesel specification (BSTI / BPC) (to be entered)', null, false,
   'Enter the density from the national fuel specification; no confirmed public value was found.')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Benchmarks and material factors.
-- VALUES ARE INDICATIVE PLACEHOLDERS: replace with the Climate TRACE and open
-- LCA figures the judges supplied before a public demo (see notes column).
-- ---------------------------------------------------------------------------
insert into public.benchmarks (country, sector, metric, value, year, source_name, source_url, notes) values
  ('BD', 'textiles_apparel', 'kg_co2e_per_piece', 0.95, 2024, 'Climate TRACE (manufacturing - textiles)',
   'https://climatetrace.org', 'placeholder: verify against the Climate TRACE download'),
  ('BD', 'textiles_apparel', 'kwh_per_piece', 1.2, 2024, 'Climate TRACE (manufacturing - textiles)',
   'https://climatetrace.org', 'placeholder: verify against the Climate TRACE download')
on conflict do nothing;

insert into public.material_factors (material, stage, kg_co2e_per_kg, source_name, source_url) values
  ('cotton', 'fibre', 1.8, 'Open LCA textile dataset (indicative)', null),
  ('cotton', 'knitted_fabric', 8.0, 'Open LCA textile dataset (indicative)', null),
  ('polyester', 'fibre', 3.4, 'Open LCA textile dataset (indicative)', null),
  ('polyester', 'woven_fabric', 10.5, 'Open LCA textile dataset (indicative)', null)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Demo factory
-- ---------------------------------------------------------------------------
insert into public.factories (id, name, country, city, mib_id, timezone, settings) values
  ('f0000000-0000-4000-8000-000000000001', 'Demo Knit Composite Ltd', 'BD', 'Gazipur', 'BD-DEMO-0001', 'Asia/Dhaka',
   '{"tariff_bdt_per_kwh": 12.5, "gas_bdt_per_m3": 30, "diesel_bdt_per_l": 110, "working_hours": [8, 22]}')
on conflict do nothing;

insert into public.lines (id, factory_id, name, type) values
  ('10000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'Cutting 1',   'cutting'),
  ('10000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', 'Sewing 1',    'sewing'),
  ('10000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000001', 'Sewing 2',    'sewing'),
  ('10000000-0000-4000-8000-000000000004', 'f0000000-0000-4000-8000-000000000001', 'Washing 1',   'washing'),
  ('10000000-0000-4000-8000-000000000005', 'f0000000-0000-4000-8000-000000000001', 'Finishing 1', 'finishing'),
  ('10000000-0000-4000-8000-000000000006', 'f0000000-0000-4000-8000-000000000001', 'Utilities',   'utility')
on conflict do nothing;

insert into public.meters (id, factory_id, line_id, name, energy_source, unit, device_id, max_per_minute) values
  ('20000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Cutting 1 DB',      'grid_electricity', 'kWh', 'MB-01', 20),
  ('20000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'Sewing 1 DB',       'grid_electricity', 'kWh', 'MB-02', 20),
  ('20000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', 'Sewing 2 DB',       'grid_electricity', 'kWh', 'MB-03', 20),
  ('20000000-0000-4000-8000-000000000004', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004', 'Washing 1 DB',      'grid_electricity', 'kWh', 'MB-04', 30),
  ('20000000-0000-4000-8000-000000000005', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000005', 'Finishing 1 DB',    'grid_electricity', 'kWh', 'MB-05', 20),
  ('20000000-0000-4000-8000-000000000006', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000006', 'Air compressor',    'grid_electricity', 'kWh', 'MB-06', 20),
  ('20000000-0000-4000-8000-000000000007', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000006', 'Boiler gas',        'natural_gas',      'm3',  'GM-01', 10),
  ('20000000-0000-4000-8000-000000000008', 'f0000000-0000-4000-8000-000000000001', null,                                   'Lighting & office', 'grid_electricity', 'kWh', 'MB-07', 10),
  ('20000000-0000-4000-8000-000000000009', 'f0000000-0000-4000-8000-000000000001', null,                                   'Diesel generator',  'diesel',           'L',   'DG-01', 5)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Demo buyer and orders (allocations are set by scripts/seed_readings.py once
-- production logs exist)
-- ---------------------------------------------------------------------------
insert into public.buyer_orgs (id, name, country) values
  ('b0000000-0000-4000-8000-000000000001', 'Demo Apparel Buyer GmbH', 'DE')
on conflict do nothing;

insert into public.orders (id, factory_id, buyer_org_id, po_number, product, pieces, start_date, end_date) values
  ('00000000-0000-4000-8000-0000000000a1', 'f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   'PO-2026-0001', 'Basic crew-neck T-shirt, 180 gsm cotton jersey', 40000, current_date - 30, current_date - 16),
  ('00000000-0000-4000-8000-0000000000a2', 'f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   'PO-2026-0002', 'Pique polo shirt, 220 gsm', 25000, current_date - 20, current_date - 8)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Demo users (only on a real Supabase stack, where auth.users has GoTrue's
-- columns). Password for all: greenthread-demo
-- ---------------------------------------------------------------------------
do $$
declare
  u record;
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'auth' and table_name = 'users' and column_name = 'encrypted_password') then
    return;
  end if;

  for u in select * from (values
      ('a0000000-0000-4000-8000-000000000001'::uuid, 'admin@demo.greenthread.test',   'factory_admin'),
      ('a0000000-0000-4000-8000-000000000002'::uuid, 'energy@demo.greenthread.test',  'energy_manager'),
      ('a0000000-0000-4000-8000-000000000003'::uuid, 'merch@demo.greenthread.test',   'merchandiser'),
      ('a0000000-0000-4000-8000-000000000004'::uuid, 'auditor@demo.greenthread.test', 'auditor'),
      ('a0000000-0000-4000-8000-000000000005'::uuid, 'buyer@demo.greenthread.test',   'buyer')) as t(id, email, role)
  loop
    execute $q$
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                              raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                              confirmation_token, recovery_token, email_change_token_new, email_change)
      values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2,
              extensions.crypt('greenthread-demo', extensions.gen_salt('bf')), now(),
              '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '')
      on conflict (id) do nothing
    $q$ using u.id, u.email;
    execute $q$
      insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
      values (gen_random_uuid(), $1, $1::text, jsonb_build_object('sub', $1::text, 'email', $2), 'email', now(), now(), now())
      on conflict do nothing
    $q$ using u.id, u.email;

    if u.role = 'buyer' then
      insert into public.buyer_org_members (user_id, buyer_org_id)
      values (u.id, 'b0000000-0000-4000-8000-000000000001') on conflict do nothing;
    else
      insert into public.factory_members (user_id, factory_id, role, valid_until)
      values (u.id, 'f0000000-0000-4000-8000-000000000001', u.role::public.member_role,
              case when u.role = 'auditor' then now() + interval '90 days' end)
      on conflict do nothing;
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Scheduler demo (add-on phase B): six flexible loads whose usual start times
-- sit on the midday peak.
-- ---------------------------------------------------------------------------
-- No demo tariff: plan 3 forbids guessed rates. Factories pick a BERC template
-- (supabase/seeds/tariff_templates.csv, entered by the team from the tariff order)
-- or type in the rates from their own bill.

insert into public.flexible_loads (id, factory_id, line_id, name, power_kw, duration_min, earliest_start, deadline,
                                   usual_start, machine_id, can_split, after_load_id) values
  ('7b000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
   'Washing batch A', 45, 90, '05:00', '16:00', '10:00', 'washer-1', false, null),
  ('7b000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
   'Washing batch B', 45, 90, '05:00', '20:00', '12:00', 'washer-1', false, null),
  ('7b000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
   'Tumble dryer (after batch A)', 30, 120, '06:00', '22:00', '11:30', 'dryer-1', false, '7b000000-0000-4000-8000-000000000001'),
  ('7b000000-0000-4000-8000-000000000004', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000006',
   'Boiler feed-water pumps', 18, 120, '04:00', '09:00', '06:00', 'boiler-1', false, null),
  ('7b000000-0000-4000-8000-000000000005', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000006',
   'Compressor receiver top-up', 22, 60, '00:00', '24:00', '11:00', 'compressor-2', true, null),
  ('7b000000-0000-4000-8000-000000000006', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000005',
   'Steam iron bank pre-heat', 15, 45, '06:00', '08:30', '07:30', 'irons', false, null)
on conflict do nothing;
