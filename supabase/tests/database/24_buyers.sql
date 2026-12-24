-- Everyone is a buyer: an order is shared with one confirmed email, and nobody else sees it.
\set ON_ERROR_STOP on
\echo '24_buyers: orders shared by email'
create function pg_temp.try(q text) returns text language plpgsql as $$
begin execute q; return 'ok'; exception when others then return sqlerrm; end $$;
create function pg_temp.be(e text) returns text language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = e), 'role', 'authenticated')::text, true);
$$;
create function pg_temp.share(e text) returns text language sql as $$
  select pg_temp.try(format('insert into public.buyer_access (order_id, factory_id, buyer_email) values (''00000000-0000-4000-8000-0000000000a1'', ''f0000000-0000-4000-8000-000000000001'', %L)', e)) $$;
grant execute on all functions in schema pg_temp to authenticated;
insert into auth.users (email, email_confirmed_at) values ('ann@brand.test', now()), ('bob@brand.test', now()), ('slow@brand.test', null);

-- a published passport
insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours) values
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2026-11-01', 'A', 1000, 10);
select public.rollup_hourly('2026-11-01 04:00+00', '2026-11-01 06:00+00');
select public.set_order_allocations('00000000-0000-4000-8000-0000000000a1',
  '[{"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2026-11-01T04:00:00Z","period_end":"2026-11-01T06:00:00Z","machine_hours":5}]');
select pg_temp.approve(id) from public.passports where order_id = '00000000-0000-4000-8000-0000000000a1' and status = 'draft';
select public.publish_passport(p.id, p.payload || '{"passport":{"version":1}}', repeat('a', 64), 'sig', 'test-key-1', 'slug-1', now(), 'c0000000-0000-4000-8000-000000000001')
  from public.passports p where p.order_id = '00000000-0000-4000-8000-0000000000a1' and p.status = 'approved';
select set_config('app.actor_id', '', true);
create function pg_temp.sees() returns text language sql as $$
  select (select count(*) from public.my_buyer_access()) || '/' || (select count(*) from public.orders) || '/' ||
         (public.buyer_passport('00000000-0000-4000-8000-0000000000a1') is not null) || '/' || (select count(*) from public.buyer_access) $$;
grant execute on all functions in schema pg_temp to authenticated;

set local role authenticated;
select pg_temp.be('ann@brand.test');
do $$ begin
  assert pg_temp.sees() = '0/0/false/0', 'a new buyer sees nothing: ' || pg_temp.sees();
  assert pg_temp.share('ann@brand.test') <> 'ok', 'and cannot share an order with themselves';
  assert (select count(*) from public.buyer_orgs) = 0 and (select count(*) from public.factories) = 0, 'nor list buyers or factories';
end $$;
select pg_temp.be('merch.a@test');
do $$ begin assert pg_temp.share('ann@brand.test') <> 'ok', 'only a factory admin shares'; end $$;
select pg_temp.be('admin.b@test');
do $$ begin assert pg_temp.share('ann@brand.test') <> 'ok', 'and only its own orders'; end $$;
select pg_temp.be('admin.a@test');
do $$ begin
  assert pg_temp.share('ann@brand.test') = 'ok' and pg_temp.share('slow@brand.test') = 'ok' and pg_temp.share('nobody@brand.test') = 'ok', 'with or without an account';
  assert pg_temp.share('ann@brand.test') like 'duplicate key%', 'once per person';
  assert pg_temp.share('Bob@Brand.test') <> 'ok' and pg_temp.share('nonsense') <> 'ok', 'a clean email';
  assert pg_temp.try('insert into public.buyer_access (order_id, factory_id) values (''00000000-0000-4000-8000-0000000000a1'', ''f0000000-0000-4000-8000-000000000001'')') like '%buyer_access_one_buyer%';
  assert (select count(*) from public.my_buyer_access()) = 0, 'the factory is not its own buyer';
end $$;
select pg_temp.be('ann@brand.test');
do $$ begin assert pg_temp.sees() = '1/1/true/0', 'the order and its passport, but no other buyer''s email: ' || pg_temp.sees(); end $$;
select pg_temp.be('bob@brand.test');
do $$ begin assert pg_temp.sees() = '0/0/false/0', 'a colleague sees nothing'; end $$;
select pg_temp.be('slow@brand.test');
do $$ begin assert pg_temp.sees() = '0/0/false/0', 'an unconfirmed email sees nothing'; end $$;
reset role;
update auth.users set email_confirmed_at = now() where email = 'slow@brand.test';
set local role authenticated;
do $$ begin assert pg_temp.sees() = '1/1/true/0', 'until it is confirmed'; end $$;
select pg_temp.be('admin.a@test');
update public.buyer_access set revoked_at = now() where buyer_email = 'ann@brand.test';
select pg_temp.be('ann@brand.test');
do $$ begin assert pg_temp.sees() = '0/0/false/0', 'taking it back works at once'; end $$;
reset role;
do $$ begin assert to_regclass('public.buyer_invites') is null and to_regprocedure('public.grant_buyer_admin(uuid,text)') is null, 'no buyer admins'; end $$;
\echo '24_buyers: ok'
rollback;
