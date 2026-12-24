-- Shared fixtures for the SQL tests. Loaded before each test file in the same
-- session; every test file ends with ROLLBACK so nothing persists.
\set ON_ERROR_STOP on
begin;

-- users
insert into auth.users (id, email) values
  ('c0000000-0000-4000-8000-000000000001', 'admin.a@test'),
  ('c0000000-0000-4000-8000-000000000002', 'energy.a@test'),
  ('c0000000-0000-4000-8000-000000000003', 'merch.a@test'),
  ('c0000000-0000-4000-8000-000000000004', 'auditor.a@test'),
  ('c0000000-0000-4000-8000-000000000005', 'expired.auditor.a@test'),
  ('c0000000-0000-4000-8000-000000000006', 'admin.b@test'),
  ('c0000000-0000-4000-8000-000000000007', 'buyer@test'),
  ('c0000000-0000-4000-8000-000000000008', 'outsider@test');

-- factory A is the seeded demo factory; factory B is another tenant
insert into public.factories (id, name, country, city) values
  ('f0000000-0000-4000-8000-000000000002', 'Other Factory B', 'BD', 'Narayanganj');
insert into public.lines (id, factory_id, name, type) values
  ('10000000-0000-4000-8000-0000000000b1', 'f0000000-0000-4000-8000-000000000002', 'Sewing B', 'sewing');
insert into public.meters (id, factory_id, line_id, name, energy_source, unit) values
  ('20000000-0000-4000-8000-0000000000b1', 'f0000000-0000-4000-8000-000000000002',
   '10000000-0000-4000-8000-0000000000b1', 'Sewing B DB', 'grid_electricity', 'kWh');

insert into public.factory_members (user_id, factory_id, role, valid_from, valid_until) values
  ('c0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'factory_admin',  now() - interval '1 day', null),
  ('c0000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', 'energy_manager', now() - interval '1 day', null),
  ('c0000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000001', 'merchandiser',   now() - interval '1 day', null),
  ('c0000000-0000-4000-8000-000000000004', 'f0000000-0000-4000-8000-000000000001', 'auditor',        now() - interval '1 day', now() + interval '30 days'),
  ('c0000000-0000-4000-8000-000000000005', 'f0000000-0000-4000-8000-000000000001', 'auditor',        now() - interval '60 days', now() - interval '1 day'),
  ('c0000000-0000-4000-8000-000000000006', 'f0000000-0000-4000-8000-000000000002', 'factory_admin',  now() - interval '1 day', null);

insert into public.buyer_org_members (user_id, buyer_org_id) values
  ('c0000000-0000-4000-8000-000000000007', 'b0000000-0000-4000-8000-000000000001');

-- readings: two full hours on Sewing 1 (A) and one on Sewing B
insert into public.readings (meter_id, ts, value, quality)
select '20000000-0000-4000-8000-000000000002', ts, 2.0, case when extract(minute from ts) < 50 then 'raw' else 'filled' end::public.reading_quality
  from generate_series('2026-11-01 04:00+00'::timestamptz, '2026-11-01 05:59+00', interval '1 minute') ts;
insert into public.readings (meter_id, ts, value)
select '20000000-0000-4000-8000-0000000000b1', ts, 1.0
  from generate_series('2026-11-01 04:00+00'::timestamptz, '2026-11-01 04:59+00', interval '1 minute') ts;

insert into public.recommendations (id, factory_id, type, title, saving_kwh, confidence) values
  ('d0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'compressed_air_leak', 'Fix air leaks', 1000, 0.8);

insert into public.signing_keys (key_id, public_key) values ('test-key-1', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');   -- 43 base64url chars, like a real Ed25519 public key

-- Test helper (plan 3): move a draft through review to approved, as the compliance flow
-- would, so tests about publishing can publish. The approver never drafts in those tests. The flow itself is tested in 12_compliance.
create function pg_temp.approve(p_passport uuid) returns void language plpgsql as $$
begin
  perform set_config('app.reviewing', 'on', true);
  update public.passports set status = 'in_review', submitted_at = now() where id = p_passport and status = 'draft';
  update public.passports set status = 'approved', approved_by = 'c0000000-0000-4000-8000-000000000002', approved_at = now()
   where id = p_passport and status = 'in_review';
  perform set_config('app.reviewing', 'off', true);
end $$;
