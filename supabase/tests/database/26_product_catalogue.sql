-- The product catalogue: a factory admin lists an order with a published passport, and every
-- signed-in, confirmed buyer then sees that product, and nothing else about the order.
\set ON_ERROR_STOP on
\echo '26_product_catalogue: listing and reading'
create function pg_temp.try(q text) returns text language plpgsql as $$
declare n int;
begin execute q; get diagnostics n = row_count; return 'ok ' || n; exception when others then return sqlerrm; end $$;
create function pg_temp.be(e text) returns text language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = e), 'role', 'authenticated')::text, true);
$$;
create function pg_temp.list(who text) returns text language sql as $$
  select pg_temp.try(format('insert into public.catalogue_listings (order_id, factory_id, listed_by) values (''00000000-0000-4000-8000-0000000000a1'', ''f0000000-0000-4000-8000-000000000001'', %L)', who)) $$;
create function pg_temp.unlist() returns text language sql as $$ select pg_temp.try('delete from public.catalogue_listings') $$;
grant execute on all functions in schema pg_temp to authenticated;
insert into auth.users (email, email_confirmed_at) values ('ann@brand.test', now()), ('slow@brand.test', null);

set local role authenticated;
select pg_temp.be('admin.a@test');
do $$ begin assert pg_temp.list('c0000000-0000-4000-8000-000000000001') not like 'ok%', 'nothing is listed before its passport is published'; end $$;
reset role;

insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours) values
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2026-11-01', 'A', 1000, 10);
select public.rollup_hourly('2026-11-01 04:00+00', '2026-11-01 06:00+00');
select set_config('request.jwt.claims', '', true);
select public.set_order_allocations('00000000-0000-4000-8000-0000000000a1',
  '[{"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2026-11-01T04:00:00Z","period_end":"2026-11-01T06:00:00Z","machine_hours":5}]');
select pg_temp.approve(id) from public.passports where order_id = '00000000-0000-4000-8000-0000000000a1' and status = 'draft';
select public.publish_passport(p.id, p.payload || '{"passport":{"version":1}}', repeat('a', 64), 'sig', 'test-key-1', 'slug-1', now(), 'c0000000-0000-4000-8000-000000000001')
  from public.passports p where p.order_id = '00000000-0000-4000-8000-0000000000a1' and p.status = 'approved';
select set_config('app.actor_id', '', true);

set local role authenticated;
select pg_temp.be('ann@brand.test');
do $$ begin
  assert (select count(*) from public.product_catalogue()) = 0, 'published is not listed';
  assert pg_temp.list((select auth.uid())::text) not like 'ok%', 'a buyer lists nothing';
end $$;
select pg_temp.be('merch.a@test');
do $$ begin assert pg_temp.list((select auth.uid())::text) not like 'ok%', 'nor a merchandiser'; end $$;
select pg_temp.be('admin.b@test');
do $$ begin assert pg_temp.list((select auth.uid())::text) not like 'ok%', 'nor another factory''s admin'; end $$;
select pg_temp.be('admin.a@test');
do $$ begin
  assert pg_temp.list('c0000000-0000-4000-8000-000000000003') not like 'ok%', 'not in someone else''s name';
  assert pg_temp.list((select auth.uid())::text) = 'ok 1', 'the factory admin lists it';
  assert pg_temp.list((select auth.uid())::text) like 'duplicate key%', 'once';
end $$;

select pg_temp.be('ann@brand.test');
do $$
declare r record; k text;
begin
  select * into strict r from public.product_catalogue();
  assert r.public_slug = 'slug-1' and r.product is not null and r.factory is not null and r.kg_co2e_per_piece is not null, 'the product and its figure';
  for k in select jsonb_object_keys(to_jsonb(r)) loop
    assert k not in ('order_id', 'factory_id', 'po_number', 'pieces', 'payload', 'listed_by'), 'not ' || k;
  end loop;
  assert to_jsonb(r)::text not like '%' || 'PO-' || '%', 'no PO number';
  assert (select count(*) from public.orders) = 0 and (select count(*) from public.catalogue_listings) = 0 and (select count(*) from public.factories) = 0
     and (select count(*) from public.passports) = 0 and (select count(*) from public.bills) = 0, 'and no order, factory, passport row or bill';
  assert pg_temp.unlist() = 'ok 0', 'a buyer takes nothing off';
end $$;
select pg_temp.be('slow@brand.test');
do $$ begin assert (select count(*) from public.product_catalogue()) = 0, 'an unconfirmed email sees nothing'; end $$;
reset role;
insert into public.profiles (user_id, status) select id, 'suspended' from auth.users where email = 'ann@brand.test'
  on conflict (user_id) do update set status = 'suspended';
set local role authenticated;
select pg_temp.be('ann@brand.test');
do $$ begin assert (select count(*) from public.product_catalogue()) = 0, 'nor a blocked account'; end $$;
reset role;
set local role anon;
do $$ begin assert pg_temp.try('select * from public.product_catalogue()') like 'permission denied%', 'nor a visitor'; exception when insufficient_privilege then null; end $$;
reset role;
update public.profiles set status = 'active' where user_id = (select id from auth.users where email = 'ann@brand.test');

set local role authenticated;
select pg_temp.be('merch.a@test');
do $$ begin assert (select count(*) from public.catalogue_listings) = 1 and pg_temp.unlist() = 'ok 0', 'a merchandiser only reads the listing'; end $$;
select pg_temp.be('admin.a@test');
do $$ begin assert pg_temp.unlist() = 'ok 1', 'the admin takes it off'; end $$;
select pg_temp.be('ann@brand.test');
do $$ begin assert (select count(*) from public.product_catalogue()) = 0, 'and it is gone at once'; end $$;
reset role;
do $$ begin assert (select count(*) from public.audit_log where entity = 'catalogue_listings') = 2, 'both changes are in the audit log'; end $$;
\echo '26_product_catalogue: ok'
rollback;
