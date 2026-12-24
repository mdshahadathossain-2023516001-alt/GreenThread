-- Auth phase 3: account status, platform admins, invites that expire.
\set ON_ERROR_STOP on
\echo '22_account_status: active, restricted, suspended, banned; platform admins; invite expiry'

insert into auth.users (id, email, raw_user_meta_data) values ('c0000000-0000-4000-8000-0000000000aa', 'staff@test', '{"name": "Staff Person"}');
insert into public.platform_admins (user_id) values ('c0000000-0000-4000-8000-0000000000aa');
insert into auth.sessions (user_id) values ('c0000000-0000-4000-8000-000000000001'), ('c0000000-0000-4000-8000-000000000001'),
                                           ('c0000000-0000-4000-8000-000000000002');
insert into public.assistant_threads (id, factory_id, user_id, title) values
  ('e0000000-0000-4000-8000-0000000000aa', 'f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'mine');
insert into public.buyer_access (factory_id, order_id, buyer_org_id) values ('f0000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000a1', 'b0000000-0000-4000-8000-000000000001')
  on conflict do nothing;

-- a passport that is approved and ready to publish
insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours) values
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2026-11-01', 'A', 1000, 10);
select public.rollup_hourly('2026-11-01 04:00+00', '2026-11-01 06:00+00');
select public.set_order_allocations('00000000-0000-4000-8000-0000000000a1',
  '[{"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2026-11-01T04:00:00Z","period_end":"2026-11-01T06:00:00Z","machine_hours":5}]');
select pg_temp.approve(id) from public.passports where order_id = '00000000-0000-4000-8000-0000000000a1' and status = 'draft';

create function pg_temp.act_as(n text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-0000000000' || n, 'role', 'authenticated', 'aal', case n when 'aa' then 'aal2' else 'aal1' end)::text, true);
$$;
-- run a statement as the signed-in user; returns the error's hint, else its message, else 'ok'
create function pg_temp.try(q text) returns text language plpgsql as $$
declare m text; h text;
begin
  execute q;
  return 'ok';
exception when others then
  get stacked diagnostics m = message_text, h = pg_exception_hint;
  return coalesce(nullif(h, ''), m);
end $$;
-- what the sign_passport Edge Function does (service role) for the factory admin
create function pg_temp.publish() returns text language sql as $$
  select pg_temp.try($q$select public.publish_passport(p.id, p.payload || '{"passport":{"version":1}}', repeat('a', 64), 'sig', 'test-key-1',
    'slug-1', now(), 'c0000000-0000-4000-8000-000000000001') from public.passports p
    where p.order_id = '00000000-0000-4000-8000-0000000000a1' and p.status = 'approved'$q$);
$$;
create function pg_temp.set_status(n text, s text) returns void language plpgsql as $$
begin
  perform pg_temp.act_as('aa');
  perform public.set_account_status(('c0000000-0000-4000-8000-0000000000' || n)::uuid, s, 'test: ' || s);
end $$;

-- ------------------------------------------------------------------ who may change a status
select pg_temp.act_as('01');
set local role authenticated;
do $$ begin
  assert not public.is_platform_admin(), 'a factory admin is not a platform admin';
  assert pg_temp.try($q$select public.set_account_status('c0000000-0000-4000-8000-000000000002', 'banned', 'because')$q$) like 'only a platform admin%', 'cannot block a colleague';
  assert pg_temp.try('select * from public.admin_list_users()') like 'only a platform admin%', 'cannot list accounts';
  assert pg_temp.try('select * from public.platform_admins') like 'permission denied%', 'cannot read platform admins';
  assert pg_temp.try($q$insert into public.platform_admins (user_id) values (auth.uid())$q$) like 'permission denied%', 'cannot become one';
  assert pg_temp.try($q$insert into public.profiles (user_id, status) values (auth.uid(), 'active')$q$) like 'permission denied%', 'cannot insert a status';
  assert pg_temp.try($q$insert into public.profiles (user_id, preferred_language) values (auth.uid(), 'bn')$q$) = 'ok', 'can still save a language';
  assert pg_temp.try($q$insert into public.profiles (user_id, preferred_language) values (auth.uid(), 'en') on conflict (user_id)
    do update set user_id = excluded.user_id, preferred_language = excluded.preferred_language$q$) = 'ok', 'and change it, as the app does';
  assert pg_temp.try($q$update public.profiles set user_id = 'c0000000-0000-4000-8000-000000000002' where user_id = auth.uid()$q$) <> 'ok', 'cannot give the row to someone else';
  assert pg_temp.try($q$update public.profiles set status = 'active' where user_id = auth.uid()$q$) like 'permission denied%', 'cannot update a status';
  assert pg_temp.try($q$insert into public.auth_events (user_id, event) values (auth.uid(), 'LOGIN_SUCCEEDED')$q$) like 'permission denied%', 'cannot write events';
end $$;
select pg_temp.act_as('aa');
do $$ declare r jsonb; n int; begin
  assert public.is_platform_admin();
  assert pg_temp.try($q$select public.set_account_status(auth.uid(), 'banned', 'myself')$q$) like 'a platform admin%', 'not yourself or another platform admin';
  assert pg_temp.try($q$select public.set_account_status('c0000000-0000-4000-8000-000000000001', 'banned', ' ')$q$) like 'give a reason%', 'needs a reason';
  assert pg_temp.try($q$select public.set_account_status('c0000000-0000-4000-8000-000000000001', 'gone', 'reason')$q$) = 'unknown status';
  assert pg_temp.try($q$select public.set_account_status(gen_random_uuid(), 'banned', 'reason')$q$) = 'user not found';
  assert (select count(*) from public.factories) = 0, 'being a platform admin shows no factory data';
  select count(*) into n from public.admin_list_users('ADMIN.A@');
  assert n = 1, 'search ignores case';
  assert (select x.memberships @> '[{"role": "factory_admin"}]' and x.status = 'active' and x.total = 1 from public.admin_list_users('admin.a@test') x), 'shows role and status';
  assert (select x.name = 'Staff Person' and x.platform_admin from public.admin_list_users('staff p') x), 'search by name';
  assert (select count(*) from public.admin_list_users('%')) = 0, 'search text is not a pattern';
  assert (select count(*) = 2 and min(x.total) > 2 from public.admin_list_users(null, null, 2, 0) x), 'pages with the full count';
end $$;

-- ------------------------------------------------------------------ restricted: reads, changes nothing
select pg_temp.set_status('01', 'restricted');
select pg_temp.act_as('01');
do $$ begin
  assert public.my_account_status() = 'restricted';
  assert (select count(*) from public.factories) = 1 and (select count(*) from public.orders) > 0, 'restricted still reads';
  assert (select count(*) from public.assistant_threads) = 1, 'and sees own chats';
  assert pg_temp.try($q$update public.factories set city = 'X'$q$) = 'account_restricted', 'no direct update';
  assert pg_temp.try($q$delete from public.orders$q$) = 'account_restricted', 'no direct delete';
  assert pg_temp.try($q$delete from public.assistant_threads$q$) = 'account_restricted', 'own rows too';
  assert pg_temp.try($q$select public.invite_member('f0000000-0000-4000-8000-000000000001', 'x@test', 'merchandiser')$q$) = 'account_restricted', 'nor through a function';
  assert pg_temp.try($q$select public.allocate_order('00000000-0000-4000-8000-0000000000a1')$q$) = 'account_restricted', 'nor a passport draft';
  assert pg_temp.try($q$select public.register_meter('f0000000-0000-4000-8000-000000000001', 'M', 'grid_electricity', 'kWh', repeat('a', 64))$q$) = 'account_restricted', 'nor a meter';
  assert pg_temp.try($q$update public.profiles set preferred_language = 'en' where user_id = auth.uid()$q$) = 'ok', 'own language still works';
end $$;
reset role;
do $$ begin assert (select count(*) from auth.sessions where user_id = 'c0000000-0000-4000-8000-000000000001') = 2, 'restricted stays signed in'; end $$;
select set_config('request.jwt.claims', '', true);
do $$ begin assert pg_temp.publish() = 'account_restricted', 'nobody publishes for a restricted admin'; end $$;

-- ------------------------------------------------------------------ suspended and banned: nothing at all
do $$ declare s text; t record; n bigint; r text; begin
  foreach s in array array['suspended', 'banned'] loop
    set local role authenticated;
    perform pg_temp.set_status('01', s);
    perform pg_temp.act_as('01');
    assert public.my_account_status() = s, 'the app can still ask why';
    assert not public.is_member('f0000000-0000-4000-8000-000000000001');
    for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
                and has_table_privilege('authenticated', c.oid, 'select') loop
      execute format('select count(*) from public.%I', t.relname) into n;
      assert n = 0, format('%s account reads %s', s, t.relname);
    end loop;
    assert pg_temp.try($q$select public.invite_member('f0000000-0000-4000-8000-000000000001', 'x@test', 'merchandiser')$q$) like 'only a factory_admin%';
    reset role;
    assert not exists (select 1 from auth.sessions where user_id = 'c0000000-0000-4000-8000-000000000001'), 'signed out everywhere';
    assert exists (select 1 from auth.sessions where user_id = 'c0000000-0000-4000-8000-000000000002'), 'others stay signed in';
    -- a service routine acting for this person is refused as well (publish_passport sets the actor)
    perform set_config('request.jwt.claims', '', true), set_config('app.actor_id', 'c0000000-0000-4000-8000-000000000001', true);
    assert pg_temp.try($q$update public.orders set product = product$q$) = 'account_blocked', 'no service write on their behalf';
    -- a nightly job has no actor
    perform set_config('app.actor_id', '', true);
    assert pg_temp.try($q$update public.orders set product = product$q$) = 'ok', 'jobs still write';
    assert pg_temp.publish() = 'account_blocked', 'nobody publishes for a blocked admin';
    perform set_config('app.actor_id', '', true);
  end loop;
end $$;

-- a buyer
set local role authenticated;
select pg_temp.act_as('07');
do $$ begin
  assert public.is_buyer_of('00000000-0000-4000-8000-0000000000a1') and public.current_buyer_org() is not null, 'buyer before';
end $$;
select pg_temp.set_status('07', 'suspended');
select pg_temp.act_as('07');
do $$ begin
  assert not public.is_buyer_of('00000000-0000-4000-8000-0000000000a1') and public.current_buyer_org() is null, 'suspended buyer';
  assert public.buyer_passport('00000000-0000-4000-8000-0000000000a1') is null;
end $$;

-- back to active: everything works again
select pg_temp.set_status('01', 'active');
select pg_temp.act_as('01');
do $$ begin
  assert public.is_member('f0000000-0000-4000-8000-000000000001', array['factory_admin']), 'access is back';
  assert pg_temp.try($q$update public.factories set city = 'Gazipur' where id = 'f0000000-0000-4000-8000-000000000001'$q$) = 'ok';
  assert (select count(*) from public.auth_events where event = 'STATUS_CHANGED') = 4, 'sees own events';
  assert pg_temp.try('select detail from public.auth_events') like 'permission denied%', 'but not the internal reason';
end $$;
select pg_temp.act_as('aa');
do $$ begin
  assert (select x.status_reason = 'test: active' and x.status = 'active' from public.admin_list_users('admin.a@test') x), 'admins see the latest reason';
  assert (select count(*) from public.admin_list_users(null, 'suspended')) = 1, 'filter by status';
end $$;
reset role;
do $$ begin
  assert (select detail ->> 'from' || '>' || (detail ->> 'to') from public.auth_events where event = 'STATUS_CHANGED' order by id limit 1) = 'active>restricted'
     and (select bool_and(actor_id = 'c0000000-0000-4000-8000-0000000000aa') from public.auth_events where event = 'STATUS_CHANGED'), 'who changed what';
  assert pg_temp.try('delete from public.auth_events') <> 'ok', 'events are append-only';
end $$;

-- the refused publishing attempts failed only because of the status
select set_config('request.jwt.claims', '', true);
do $$ begin assert pg_temp.publish() = 'ok', 'an active admin publishes'; end $$;

-- ------------------------------------------------------------------ no table is forgotten
do $$ declare missing text; begin
  select string_agg(c.relname, ', ') into missing from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and has_any_column_privilege('authenticated', c.oid, 'select, insert, update')
     and not exists (select 1 from pg_policy p where p.polrelid = c.oid and not p.polpermissive and p.polname = 'blocked accounts are shut out');
  assert missing is null, 'add the "blocked accounts are shut out" policy to: ' || missing;
  select string_agg(c.relname, ', ') into missing from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
     and c.relname not in ('profiles', 'platform_admins', 'auth_events', 'login_attempts', 'rate_limits', 'mcp_tool_calls')
     and not exists (select 1 from pg_trigger g where g.tgrelid = c.oid and g.tgname = 'account_must_be_active');
  assert missing is null, 'add the account_must_be_active trigger to: ' || missing;
end $$;

-- ------------------------------------------------------------------ invites expire after 7 days
set local role authenticated;
select pg_temp.act_as('01');
select public.invite_member('f0000000-0000-4000-8000-000000000001', e || '@test', 'merchandiser') from unnest(array['old', 'renewed', 'fresh']) e;
do $$ begin
  assert (select bool_and(expires_at = now() + interval '7 days') from public.factory_invites where email like any (array['old@%', 'renewed@%', 'fresh@%']));
end $$;
reset role;
update public.factory_invites set expires_at = now() - interval '1 minute' where email in ('old@test', 'renewed@test');
set local role authenticated;
select public.invite_member('f0000000-0000-4000-8000-000000000001', 'renewed@test', 'energy_manager');
select public.revoke_invite(factory_id, id) from public.factory_invites where email = 'fresh@test';
reset role;
create function pg_temp.accept_all(e text) returns void language plpgsql as $$
declare i record; before text := current_setting('request.jwt.claims', true); begin
  perform set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = e), 'role', 'authenticated')::text, true);
  for i in select id from public.my_invites() loop perform public.answer_invite(i.id, true); end loop;
  perform set_config('request.jwt.claims', coalesce(before, ''), true);
end $$;
insert into auth.users (email) values ('old@test'), ('renewed@test'), ('fresh@test');
select pg_temp.accept_all(e || '@test') from unnest(array['old', 'renewed', 'fresh']) e;
do $$ begin
  assert (select string_agg(u.email || ':' || m.role, ',') from public.factory_members m join auth.users u on u.id = m.user_id
           where u.email in ('old@test', 'renewed@test', 'fresh@test')) = 'renewed@test:energy_manager', 'only the renewed invite gives a role';
  assert (select accepted_at is null from public.factory_invites where email = 'old@test'), 'an expired invite is not marked used';
end $$;
\echo '22_account_status: ok'
rollback;
