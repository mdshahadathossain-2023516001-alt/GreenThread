-- Row-level security: tenants are isolated and each role sees only its slice.
\set ON_ERROR_STOP on
\echo '01_rls: tenant isolation and role matrix'

-- seed a draft passport and a published one for order A1 (as owner)
select public.set_order_allocations('00000000-0000-4000-8000-0000000000a1',
  '[{"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2026-11-01T04:00:00Z","period_end":"2026-11-01T06:00:00Z","machine_hours":2}]');

-- ---------- factory B admin cannot read factory A ----------
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.factories) = 1, 'B sees only its own factory';
  assert (select count(*) from public.factories where id = 'f0000000-0000-4000-8000-000000000001') = 0, 'B cannot see factory A';
  assert (select count(*) from public.lines where factory_id = 'f0000000-0000-4000-8000-000000000001') = 0, 'B cannot see A lines';
  assert (select count(*) from public.meters where factory_id = 'f0000000-0000-4000-8000-000000000001') = 0, 'B cannot see A meters';
  assert (select count(*) from public.readings where meter_id = '20000000-0000-4000-8000-000000000002') = 0, 'B cannot see A readings';
  assert (select count(*) from public.readings) = 60, 'B sees its own 60 readings';
  assert (select count(*) from public.orders) = 0, 'B cannot see A orders';
  assert (select count(*) from public.passports) = 0, 'B cannot see A passports';
  assert (select count(*) from public.factory_members where factory_id = 'f0000000-0000-4000-8000-000000000001') = 0, 'B cannot list A members';
  assert not public.is_member('f0000000-0000-4000-8000-000000000001'), 'is_member false across tenants';
end $$;
do $$ declare ok boolean := false; begin
  begin
    insert into public.lines (factory_id, name, type) values ('f0000000-0000-4000-8000-000000000001', 'Injected', 'sewing');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'B cannot add a line to factory A';
end $$;
do $$ begin
  update public.factories set name = 'pwned' where id = 'f0000000-0000-4000-8000-000000000001';
  assert not found, 'B cannot rename factory A';
end $$;
reset role;

-- ---------- energy manager ----------
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  assert (select count(*) from public.readings) = 120, 'energy manager reads A readings only';
  assert (select count(*) from public.orders) = 0, 'energy manager does not read orders';
  assert (select count(*) from public.recommendations) = 1, 'energy manager reads recommendations';
  update public.recommendations set status = 'done' where id = 'd0000000-0000-4000-8000-000000000001';
  assert found, 'energy manager can mark a recommendation done';
  begin
    update public.recommendations set saving_kwh = 1e9 where id = 'd0000000-0000-4000-8000-000000000001';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'energy manager cannot change recommendation savings';
  insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours)
  values ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', '2026-11-02', 'A', 100, 8);
  insert into public.bills (factory_id, provider, status) values ('f0000000-0000-4000-8000-000000000001', 'DESCO', 'pending_review');
end $$;
do $$ declare ok boolean := false; begin
  begin
    insert into public.lines (factory_id, name, type) values ('f0000000-0000-4000-8000-000000000001', 'EM line', 'sewing');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'energy manager cannot add lines';
end $$;
reset role;

-- rejecting needs a reason
update public.recommendations set status = 'open' where false;  -- no-op as owner
insert into public.recommendations (id, factory_id, type, title) values
  ('d0000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', 'idle_machines', 'Switch off idle machines');
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  begin
    update public.recommendations set status = 'rejected' where id = 'd0000000-0000-4000-8000-000000000002';
  exception when check_violation then ok := true; end;
  assert ok, 'reject without reason fails';
  update public.recommendations set status = 'rejected', status_reason = 'already done last year'
   where id = 'd0000000-0000-4000-8000-000000000002';
  assert (select status_changed_by from public.recommendations where id = 'd0000000-0000-4000-8000-000000000002')
         = 'c0000000-0000-4000-8000-000000000002', 'status change records the actor';
end $$;
reset role;

-- ---------- merchandiser ----------
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  assert (select count(*) from public.readings) = 0, 'merchandiser does not read raw readings';
  assert (select count(*) from public.orders) = 2, 'merchandiser reads orders';
  assert (select count(*) from public.passports) = 1, 'merchandiser reads the draft';
  begin
    update public.passports set payload = '{}' where order_id = '00000000-0000-4000-8000-0000000000a1';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'merchandiser cannot edit passport payloads directly';
end $$;
reset role;

-- ---------- auditors: valid window vs expired ----------
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  assert (select count(*) from public.readings) = 120, 'auditor reads readings';
  assert (select count(*) from public.audit_log) > 0, 'auditor reads audit log';
  begin
    insert into public.lines (factory_id, name, type) values ('f0000000-0000-4000-8000-000000000001', 'Auditor line', 'sewing');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'auditor cannot write';
end $$;
reset role;
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.factories) = 0, 'expired auditor sees nothing';
  assert (select count(*) from public.readings) = 0, 'expired auditor sees no readings';
end $$;
reset role;

-- ---------- buyer: nothing until shared, then only published ----------
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000007","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.orders) = 0, 'buyer sees no orders before sharing';
  assert public.current_buyer_org() = 'b0000000-0000-4000-8000-000000000001', 'current_buyer_org works';
end $$;
reset role;

select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
insert into public.buyer_access (buyer_org_id, order_id, factory_id, granted_by)
values ('b0000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000a1',
        'f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001');
reset role;

select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000007","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.orders) = 1, 'buyer sees the shared order';
  assert (select count(*) from public.passports) = 0, 'buyer does not see drafts';
  assert (select count(*) from public.readings) = 0, 'buyer sees no readings';
  assert (select count(*) from public.factories) = 0, 'buyer is not a factory member';
end $$;
reset role;

-- approve and publish (as service) and check buyer visibility, then revoke
select pg_temp.approve(id) from public.passports where order_id = '00000000-0000-4000-8000-0000000000a1' and status = 'draft';
select public.publish_passport(p.id, p.payload || '{"passport":{"version":1}}', repeat('a', 64), 'sig', 'test-key-1',
                               'slug-rls-1', now(), 'c0000000-0000-4000-8000-000000000001')
  from public.passports p where p.order_id = '00000000-0000-4000-8000-0000000000a1' and p.status = 'approved';

select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000007","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  -- plan 3: buyers read the published passport through buyer_passport(), limited to the shared fields
  assert public.buyer_passport('00000000-0000-4000-8000-0000000000a1') ->> 'status' = 'published', 'buyer sees the published passport';
  assert (select count(*) from public.passports) = 0, 'buyers do not read passport rows directly';
end $$;
reset role;
update public.buyer_access set revoked_at = now() where order_id = '00000000-0000-4000-8000-0000000000a1';
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000007","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.orders) = 0, 'revoked buyer loses the order';
  assert (select count(*) from public.passports) = 0, 'revoked buyer loses the passport';
  assert public.buyer_passport('00000000-0000-4000-8000-0000000000a1') is null, 'revoked buyer loses the passport (function)';
end $$;
reset role;

-- ---------- outsider and anon ----------
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000008","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.factories) = 0, 'outsider sees no factories';
  assert (select count(*) from public.emission_factors) >= 5, 'reference data is readable';
end $$;
reset role;

select set_config('request.jwt.claims', '', true);
set local role anon;
do $$ declare ok boolean := false; begin
  begin
    perform count(*) from public.factories;
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'anon cannot read factories';
  assert public.get_public_passport('slug-rls-1') ->> 'status' = 'published', 'anon can verify a public passport';
  assert public.get_public_passport('does-not-exist') is null, 'unknown slug returns null';
end $$;
do $$ declare ok boolean := false; begin
  begin
    perform public.publish_passport(gen_random_uuid(), '{}', repeat('a', 64), 's', 'k', 's', now(), gen_random_uuid());
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'anon cannot call publish_passport';
end $$;
reset role;

-- ---------- invites ----------
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ declare r jsonb; ok boolean := false; begin
  r := public.invite_member('f0000000-0000-4000-8000-000000000001', 'outsider@test', 'merchandiser');
  assert r ->> 'status' = 'invited', 'an existing user is asked first';
  r := public.invite_member('f0000000-0000-4000-8000-000000000001', 'New.Person@test', 'energy_manager');
  assert r ->> 'status' = 'invited', 'unknown email gets an invite';
  begin
    perform public.invite_member('f0000000-0000-4000-8000-000000000001', 'aud@test', 'auditor');
  exception when check_violation then ok := true; end;
  assert ok, 'auditor invites need an end date';
end $$;
reset role;
create function pg_temp.accept_all(e text) returns void language plpgsql as $$
declare i record; before text := current_setting('request.jwt.claims', true); begin
  perform set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = e), 'role', 'authenticated')::text, true);
  for i in select id from public.my_invites() loop perform public.answer_invite(i.id, true); end loop;
  perform set_config('request.jwt.claims', coalesce(before, ''), true);
end $$;
insert into auth.users (email) values ('new.person@test');
select pg_temp.accept_all('new.person@test');
do $$ begin
  assert exists (select 1 from public.factory_members m join auth.users u on u.id = m.user_id
                  where u.email = 'new.person@test' and m.role = 'energy_manager'), 'invite accepted';
end $$;

-- an admin's row is locked for people using the app; the owner still cannot remove the last admin
do $$ declare ok boolean := false; begin
  begin
    delete from public.factory_members where user_id = 'c0000000-0000-4000-8000-000000000006';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'admin rows are locked while a person is signed in';
end $$;
select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', '', true);
do $$ declare ok boolean := false; begin
  begin
    delete from public.factory_members where user_id = 'c0000000-0000-4000-8000-000000000006';
  exception when check_violation then ok := true; end;
  assert ok, 'last factory_admin cannot be removed';
end $$;

-- audit log is append-only and records the actor
do $$ declare ok boolean := false; begin
  assert exists (select 1 from public.audit_log where entity = 'buyer_access'
                  and actor_id = 'c0000000-0000-4000-8000-000000000001'), 'audit row records the actor';
  begin
    delete from public.audit_log;
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'audit log cannot be deleted, even by the owner';
end $$;

\echo '01_rls: ok'
rollback;
