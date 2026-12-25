-- Sign-in records, limits, two-step sign-in, signing out everywhere, the Security screen.
\set ON_ERROR_STOP on
\echo '25_sign_in_security: records, limits, two-step sign-in'
create function pg_temp.try(q text) returns text language plpgsql as $$
declare m text; h text;
begin execute q; return 'ok'; exception when others then
  get stacked diagnostics m = message_text, h = pg_exception_hint; return coalesce(nullif(h, ''), m); end $$;
create function pg_temp.act_as(n text, aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-0000000000' || n, 'role', 'authenticated', 'aal', aal)::text, true);
$$;
create function pg_temp.from_ip(ip text) returns void language sql as $$
  select set_config('request.headers', json_build_object('cf-connecting-ip', ip, 'x-forwarded-for', '9.9.9.9', 'user-agent', 'test browser')::text, true);
$$;
create function pg_temp.events(n text) returns text language sql security definer as $$
  select string_agg(event, ',' order by id) from public.auth_events where user_id = ('c0000000-0000-4000-8000-0000000000' || n)::uuid $$;
insert into auth.users (id, email) values ('c0000000-0000-4000-8000-0000000000aa', 'staff@test');
insert into public.platform_admins (user_id) values ('c0000000-0000-4000-8000-0000000000aa');

-- ---------- records, however the sign-in was made ----------
do $$ begin
  assert public.ip_prefix('203.0.113.77') = '203.0.113.0/24' and public.ip_prefix('2001:db8:1:2::9') = '2001:db8:1::/48' and public.ip_prefix('x') is null, 'never a full address';
  insert into auth.sessions (user_id, ip, user_agent) values ('c0000000-0000-4000-8000-0000000000aa', '203.0.113.77', repeat('b', 500));
  update auth.users set recovery_sent_at = now() where email = 'staff@test';
  update auth.users set encrypted_password = 'hash' where email = 'staff@test';
  update auth.users set last_sign_in_at = now() where email = 'staff@test';
  insert into auth.identities (user_id, provider) values ('c0000000-0000-4000-8000-0000000000aa', 'google');
  assert pg_temp.events('aa') = 'USER_REGISTERED,LOGIN_SUCCEEDED,PASSWORD_RESET_REQUESTED,PASSWORD_RESET,GOOGLE_LINKED', pg_temp.events('aa');
  assert (select ip_prefix = '203.0.113.0/24' and length(user_agent) = 400 from public.auth_events where event = 'LOGIN_SUCCEEDED');
  assert not exists (select 1 from public.auth_events e where e::text like '%hash%' or e::text like '%113.77%'), 'no password, no full address';
  insert into auth.users (id, email, raw_app_meta_data) values ('c0000000-0000-4000-8000-0000000000ab', 'g@test', '{"provider": "google"}');
  insert into auth.identities (user_id, provider) values ('c0000000-0000-4000-8000-0000000000ab', 'google');
  assert pg_temp.events('ab') = 'USER_REGISTERED_GOOGLE';
  insert into public.profiles (user_id, status) values ('c0000000-0000-4000-8000-0000000000ab', 'suspended');
  insert into auth.sessions (user_id) values ('c0000000-0000-4000-8000-0000000000ab');
  assert pg_temp.events('ab') = 'USER_REGISTERED_GOOGLE,LOGIN_BLOCKED';
end $$;
-- a fault in recording does not stop a sign-in
alter table public.auth_events add constraint broken check (event <> 'LOGIN_SUCCEEDED') not valid;
set client_min_messages = error;
insert into auth.sessions (user_id) values ('c0000000-0000-4000-8000-000000000002');
reset client_min_messages;
alter table public.auth_events drop constraint broken;

-- ---------- limits ----------
set local role anon;
select set_config('request.jwt.claims', '', true), pg_temp.from_ip('198.51.100.5');
do $$ begin
  assert pg_temp.try('select * from public.login_attempts') like 'permission denied%';
  assert pg_temp.try('select * from public.auth_events') like 'permission denied%';
  for i in 1..9 loop assert public.login_failed('ADMIN.A@test ') and public.login_failed('nobody@test'), 'nine tries'; end loop;
  assert not public.login_failed('admin.a@test') and not public.login_failed('nobody@test'), 'the same with and without an account';
  assert not public.login_allowed('admin.a@test') and not public.login_allowed('Nobody@Test');
  assert public.login_allowed('merch.a@test'), 'others on the same network can sign in';
  perform pg_temp.from_ip('198.51.100.200');
  assert not public.login_allowed('admin.a@test'), 'same network';
  perform pg_temp.from_ip('198.51.101.5');
  assert public.login_allowed('admin.a@test'), 'the person is not locked out elsewhere';
  perform pg_temp.from_ip('198.51.100.5');
  for i in 1..60 loop perform public.login_failed('x' || i || '@test'); end loop;
  assert not public.login_allowed('merch.a@test'), 'fifty in all from one network';
  assert not public.login_failed(null) and not public.login_failed(repeat('x', 400));
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.login_attempts) = 50 and (select count(*) from public.auth_events where event = 'LOGIN_FAILED') = 50, 'and no more is stored';
  assert (select count(*) from public.auth_events where event = 'LOGIN_FAILED' and user_id = 'c0000000-0000-4000-8000-000000000001') = 10;
  update public.login_attempts set created_at = now() - interval '16 minutes';
  assert public.login_allowed('admin.a@test'), 'after 15 minutes';
end $$;

-- ---------- why a sign-in or a reset was refused, within the same limits ----------
savepoint reasons;
update auth.users set encrypted_password = 'x' where email = 'admin.a@test';
update auth.users set encrypted_password = null where email = 'merch.a@test';
set local role anon;
select pg_temp.from_ip('198.51.100.5');
do $$ begin
  for i in 1..9 loop
    assert public.login_refused(' ADMIN.A@test') = 'wrong_password' and public.login_refused('nobody@test') = 'no_account';
  end loop;
  assert public.login_refused('merch.a@test') = 'no_password';
  assert public.login_refused('admin.a@test') = 'rate_limited' and public.login_refused('nobody@test') = 'rate_limited', 'the tenth';
  assert public.login_refused(null) = 'rate_limited';
  assert public.reset_refused('Admin.A@test ') is null, 'wrong passwords do not stop a reset';
  for i in 1..10 loop assert public.reset_refused('new@test') = 'no_account'; end loop;
  assert public.reset_refused('new@test') = 'rate_limited' and public.reset_refused(null) = 'rate_limited';
  assert public.login_allowed('new@test'), 'and asking for a link uses up no sign-in attempts';
  for i in 1..60 loop perform public.reset_refused('y' || i || '@test'); end loop;
  assert public.reset_refused('admin.a@test') = 'rate_limited' and public.login_refused('z@test') = 'rate_limited', 'fifty in all from one network';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.login_attempts where created_at > now() - interval '15 minutes') = 50;
end $$;
rollback to savepoint reasons;

-- ---------- two-step sign-in ----------
insert into auth.mfa_factors (user_id) values ('c0000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.act_as('01');
do $$ begin assert public.mfa_ok() and (select count(*) from public.factories) = 1, 'an unfinished set-up changes nothing'; end $$;
reset role;
update auth.mfa_factors set status = 'verified';
do $$ begin assert pg_temp.events('01') like '%,MFA_ENABLED'; end $$;
set local role authenticated;
do $$ declare t record; n bigint; begin
  assert not public.mfa_ok() and not public.is_member('f0000000-0000-4000-8000-000000000001'), 'a password alone is not enough';
  for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
              and has_table_privilege('authenticated', c.oid, 'select') loop
    execute format('select count(*) from public.%I', t.relname) into n;
    assert n = 0, 'without the code reads ' || t.relname;
  end loop;
  assert pg_temp.try('update public.factories set city = ''X''') = 'mfa_required';
  assert pg_temp.try($q$select public.invite_member('f0000000-0000-4000-8000-000000000001', 'x@test', 'merchandiser')$q$) <> 'ok';
end $$;
select pg_temp.act_as('01', 'aal2');
do $$ begin
  assert public.is_member('f0000000-0000-4000-8000-000000000001', array['factory_admin']) and (select count(*) from public.factories) = 1, 'with the code';
  assert pg_temp.try('update public.factories set city = ''Gazipur''') = 'ok';
end $$;
select pg_temp.act_as('02');
do $$ begin assert (select count(*) from public.factories) = 1, 'people without two-step sign-in are not affected'; end $$;

-- ---------- platform admins need the code, and see the records ----------
select pg_temp.act_as('aa');
do $$ begin
  assert not public.is_platform_admin() and public.platform_admin_needs_code();
  assert pg_temp.try('select * from public.admin_list_users()') like 'only a platform admin%';
  assert pg_temp.try('select * from public.admin_security_events()') like 'only a platform admin%';
end $$;
select pg_temp.act_as('01', 'aal2');
do $$ begin
  assert not public.is_platform_admin() and not public.platform_admin_needs_code();
  assert pg_temp.try('select * from public.admin_security_alerts()') like 'only a platform admin%';
  assert not exists (select 1 from public.auth_events where user_id is distinct from auth.uid()), 'people see only their own';
end $$;
select pg_temp.act_as('aa', 'aal2');
do $$ declare a record; begin
  assert public.is_platform_admin() and not public.platform_admin_needs_code();
  select * into a from public.admin_security_alerts();
  assert a.ip_prefix = '198.51.100.0/24' and a.failures = 50 and a.accounts >= 1, 'one alert row';
  assert exists (select 1 from public.admin_security_events('LOGIN_FAILED', 100) x where x.email = 'admin.a@test' and x.total = 50);
  assert exists (select 1 from public.admin_security_events('GRANT_ADMIN') x where x.email = 'staff@test' and x.detail ->> 'role' = 'platform_admin'), 'admin grants';
  assert not exists (select 1 from public.admin_security_events(null, 100) x where x.event = 'LOGIN_SUCCEEDED');
  assert (select count(*) from public.admin_security_events(null, 2)) = 2;
end $$;

-- ---------- sign out everywhere; unused sessions end ----------
reset role;
insert into auth.sessions (user_id) values ('c0000000-0000-4000-8000-000000000004'), ('c0000000-0000-4000-8000-000000000004');
insert into auth.sessions (user_id, created_at, refreshed_at) values
  ('c0000000-0000-4000-8000-000000000005', now() - interval '30 days', now() at time zone 'UTC'),
  ('c0000000-0000-4000-8000-000000000005', now() - interval '30 days', (now() - interval '8 days') at time zone 'UTC'),
  ('c0000000-0000-4000-8000-000000000005', now() - interval '8 days', null);
set local role authenticated;
select pg_temp.act_as('04');
select public.sign_out_everywhere();
do $$ begin assert pg_temp.try('select public.end_stale_sessions()') like 'permission denied%'; end $$;
reset role;
do $$ begin
  assert not exists (select 1 from auth.sessions where user_id = 'c0000000-0000-4000-8000-000000000004') and pg_temp.events('04') like '%SIGNED_OUT_ALL';
  assert exists (select 1 from auth.sessions where user_id = 'c0000000-0000-4000-8000-000000000002'), 'only my own';
  assert public.end_stale_sessions() = 2, 'two are stale';
  assert (select count(*) from auth.sessions where user_id = 'c0000000-0000-4000-8000-000000000005') = 1, 'unused for 7 days';
end $$;
\echo '25_sign_in_security: ok'
rollback;
