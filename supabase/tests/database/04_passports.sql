-- Passport lifecycle: publish, immutability, versions, public lookup.
\set ON_ERROR_STOP on
\echo '04_passports: publish, supersede, immutability'

insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours) values
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2026-11-01', 'A', 1000, 10);
select public.rollup_hourly('2026-11-01 04:00+00', '2026-11-01 06:00+00');
select public.set_order_allocations('00000000-0000-4000-8000-0000000000a1',
  '[{"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2026-11-01T04:00:00Z","period_end":"2026-11-01T06:00:00Z","machine_hours":5}]');

-- direct publishing (bypassing publish_passport) is blocked even for the owner
do $$ declare ok boolean := false; begin
  begin
    update public.passports set status = 'published', sha256 = repeat('b', 64), signature = 'x', key_id = 'test-key-1',
           public_slug = 'sneaky', published_at = now()
     where order_id = '00000000-0000-4000-8000-0000000000a1';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'status cannot be set to published directly';
end $$;

-- a draft cannot be published (plan 3: approval first)
do $$ declare ok boolean := false; d public.passports; begin
  select * into d from public.passports where order_id = '00000000-0000-4000-8000-0000000000a1' and status = 'draft';
  begin
    perform public.publish_passport(d.id, d.payload || '{"passport":{}}', repeat('a', 64), 'sig', 'test-key-1', 'v0', now(),
                                    'c0000000-0000-4000-8000-000000000001');
  exception when check_violation then ok := true; end;
  assert ok, 'an unapproved passport cannot be published';
end $$;
select pg_temp.approve(id) from public.passports where order_id = '00000000-0000-4000-8000-0000000000a1' and status = 'draft';

-- a non-admin actor cannot publish; a tampered payload is refused
do $$ declare ok boolean := false; d public.passports; begin
  select * into d from public.passports where order_id = '00000000-0000-4000-8000-0000000000a1' and status = 'approved';
  begin
    perform public.publish_passport(d.id, d.payload || '{"passport":{}}', repeat('a', 64), 'sig', 'test-key-1', 'v1', now(),
                                    'c0000000-0000-4000-8000-000000000003');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'merchandiser cannot publish';
  ok := false;
  begin
    perform public.publish_passport(d.id, jsonb_set(d.payload, '{emissions,kg_co2e_total}', '0'), repeat('a', 64), 'sig',
                                    'test-key-1', 'v1', now(), 'c0000000-0000-4000-8000-000000000001');
  exception when check_violation then ok := true; end;
  assert ok, 'payload must match the reviewed draft';
  ok := false;
  begin
    perform public.publish_passport(d.id, d.payload, repeat('a', 64), 'sig', 'no-such-key', 'v1', now(),
                                    'c0000000-0000-4000-8000-000000000001');
  exception when check_violation then ok := true; end;
  assert ok, 'unknown key refused';
end $$;

-- publish v1
select public.publish_passport(p.id, p.payload || '{"passport":{"version":1}}', repeat('a', 64), 'sig1', 'test-key-1', 'v1-slug',
                               now(), 'c0000000-0000-4000-8000-000000000001')
  from public.passports p where p.order_id = '00000000-0000-4000-8000-0000000000a1' and p.status = 'approved';

do $$ declare ok boolean := false; begin
  begin
    update public.passports set payload = payload || '{"tampered":true}' where public_slug = 'v1-slug';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'published payload is immutable, even for the owner/service role';
  ok := false;
  begin
    delete from public.passports where public_slug = 'v1-slug';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'published passports cannot be deleted';
end $$;

-- correction: new draft v2, publish, v1 becomes superseded and still readable
select public.allocate_order('00000000-0000-4000-8000-0000000000a1');
do $$ begin
  assert (select version from public.passports where order_id = '00000000-0000-4000-8000-0000000000a1' and status = 'draft') = 2,
    'correction creates version 2';
end $$;
select pg_temp.approve(id) from public.passports where order_id = '00000000-0000-4000-8000-0000000000a1' and status = 'draft';
select public.publish_passport(p.id, p.payload || '{"passport":{"version":2}}', repeat('c', 64), 'sig2', 'test-key-1', 'v2-slug',
                               now(), 'c0000000-0000-4000-8000-000000000001', 'machine hours corrected')
  from public.passports p where p.order_id = '00000000-0000-4000-8000-0000000000a1' and p.status = 'approved';

do $$ declare v1 jsonb; v2 jsonb; ok boolean := false; begin
  v1 := public.get_public_passport('v1-slug');
  v2 := public.get_public_passport('v2-slug');
  assert v1 ->> 'status' = 'superseded', 'v1 superseded';
  assert v1 ->> 'superseded_reason' = 'machine hours corrected', 'reason kept';
  assert v1 ->> 'latest_slug' = 'v2-slug', 'v1 links to latest';
  assert v1 ->> 'sha256' = repeat('a', 64), 'v1 hash unchanged';
  assert v2 ->> 'status' = 'published' and v2 ->> 'latest_slug' is null, 'v2 is current';
  assert v2 ->> 'public_key' = repeat('A', 43), 'public key returned';
  begin
    update public.passports set superseded_reason = 'edited' where public_slug = 'v1-slug';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'superseded passports are read-only';
end $$;

\echo '04_passports: ok'
rollback;
