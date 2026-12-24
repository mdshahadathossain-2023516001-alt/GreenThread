-- Buyer organisations: verified by GreenThread; buyers join only by accepting an invite from the right domain.
\set ON_ERROR_STOP on
\echo '24_buyers: verification, invites, organisation admins'
create function pg_temp.try(q text) returns text language plpgsql as $$
declare h text; begin
  execute q; return 'ok';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(nullif(h, ''), sqlerrm);
end $$;
create function pg_temp.be(e text) returns text language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = e), 'role', 'authenticated')::text, true);
$$;
grant execute on all functions in schema pg_temp to authenticated;
insert into auth.users (email, email_confirmed_at) values ('staff@test', now()), ('boss@brand.test', now()), ('ann@brand.test', now()), ('bob@brand.test', now());
insert into public.platform_admins (user_id) select id from auth.users where email = 'staff@test';
select id as org from public.create_buyer_org_admin('Brand GmbH', 'de', 'brand.test', 'boss@brand.test') \gset
insert into public.buyer_orgs (name) values ('No Domain Ltd') returning id as bare \gset
select set_config('t.org', :'org', true), set_config('t.bare', :'bare', true);
create function pg_temp.invite(e text, f text default 'f0000000-0000-4000-8000-000000000001', org text default current_setting('t.org')) returns text language sql as $$
  select pg_temp.try(format('select public.invite_buyer(%L, %L, %L)', org, e, f)) $$;
grant execute on all functions in schema pg_temp to authenticated;

set local role authenticated;
-- ------------------------------------------------------------------ before it is verified
select pg_temp.be('merch.a@test');
do $$ begin
  assert pg_temp.invite('ann@brand.test') = 'buyer_unverified', 'nobody is invited to an unverified organisation';
  assert pg_temp.try(format('select public.review_buyer_org(%L, true)', current_setting('t.org'))) like 'only a platform admin%';
  assert pg_temp.try('select * from public.admin_list_buyer_orgs()') like 'only a platform admin%';
  assert pg_temp.try('update public.buyer_orgs set verified_at = now()') like 'permission denied%', 'no direct verifying';
  assert pg_temp.try('select review_note from public.buyer_orgs') like 'permission denied%', 'the review note is internal';
  assert (select count(*) from public.buyer_orgs where verified_at is null) = 2, 'the verified mark is visible';
end $$;
select pg_temp.be('boss@brand.test');
do $$ begin
  assert pg_temp.invite('ann@brand.test', null) = 'buyer_unverified', 'nor by its own admin';
  assert pg_temp.try(format('select public.review_buyer_org(%L, true)', current_setting('t.org'))) like 'only a platform admin%', 'nobody verifies themselves';
end $$;
select pg_temp.be('staff@test');
do $$ declare o text := current_setting('t.org'); begin
  assert (select admins = '{boss@brand.test}' and members = 1 from public.admin_list_buyer_orgs() where id = o::uuid);
  assert pg_temp.try(format('select public.review_buyer_org(%L, false)', o)) like 'give a reason%';
  assert pg_temp.try(format('select public.review_buyer_org(%L, true)', current_setting('t.bare'))) = 'buyer_domain_missing';
  assert pg_temp.try(format('select public.review_buyer_org(%L, true, null, ''Bare.Test'')', current_setting('t.bare'))) = 'ok', 'the domain can be filled in';
  assert pg_temp.try('select public.review_buyer_org(gen_random_uuid(), true)') = 'buyer organisation not found';
  assert pg_temp.try(format('select public.review_buyer_org(%L, false, ''not the real brand'')', o)) = 'ok';
  assert (select rejected_at is not null and verified_at is null from public.admin_list_buyer_orgs() where id = o::uuid);
  assert pg_temp.try(format('select public.review_buyer_org(%L, true)', o)) = 'ok', 'and verified after all';
  assert (select rejected_at is null and verified_at is not null from public.admin_list_buyer_orgs() where id = o::uuid);
end $$;

-- ------------------------------------------------------------------ inviting
select pg_temp.be('merch.a@test');
do $$ begin
  assert pg_temp.invite('ann@evil.test') = 'buyer_domain' and pg_temp.invite('ann@sub.brand.test') = 'buyer_domain'
     and pg_temp.invite('ann@evil.test@brand.test') = 'buyer_domain' and pg_temp.invite('ann@brand.test.evil.test') = 'buyer_domain', 'only the organisation''s own domain';
  assert pg_temp.invite('Ann@Brand.test') = 'ok';
  assert public.invite_buyer(current_setting('t.org')::uuid, 'nobody@brand.test', 'f0000000-0000-4000-8000-000000000001') - 'email'
       = public.invite_buyer(current_setting('t.org')::uuid, 'boss@brand.test', 'f0000000-0000-4000-8000-000000000001') - 'email', 'a factory cannot tell who is already there';
  assert (select count(*) from public.buyer_invites) = 3;
  assert pg_temp.invite('ann@brand.test', null) like 'only a factory_admin%', 'not in the organisation''s own name';
  assert pg_temp.invite('ann@brand.test', 'f0000000-0000-4000-8000-000000000002') like 'only a factory_admin%', 'nor for another factory';
  assert pg_temp.try(format('insert into public.buyer_invites (buyer_org_id, email) values (%L, ''x@brand.test'')', current_setting('t.org'))) like 'permission denied%';
end $$;
select pg_temp.be('energy.a@test');
do $$ begin
  assert pg_temp.invite('ann@brand.test') like 'only a factory_admin%' and (select count(*) from public.buyer_invites) = 0, 'other roles neither invite nor read';
end $$;
select pg_temp.be('admin.b@test');
do $$ begin
  assert (select count(*) from public.buyer_invites) = 0, 'another factory sees nothing';
  assert pg_temp.invite('ann@brand.test', 'f0000000-0000-4000-8000-000000000002') = 'ok';
end $$;

-- ------------------------------------------------------------------ accepting, and the organisation's admin
select pg_temp.be('ann@brand.test');
do $$ declare o uuid := current_setting('t.org'); begin
  assert (select count(*) = 1 and min(kind) = 'buyer' and min(org_name) = 'Brand GmbH' from public.my_invites()), 'two factories, one question';
  assert (public.answer_invite((select id from public.my_invites()), true) ->> 'buyer_org_id')::uuid = o;
  assert public.current_buyer_org() = o and not public.is_buyer_admin(o) and (select count(*) from public.my_invites()) = 0;
  assert pg_temp.try(format('select * from public.list_buyer_members(%L)', o)) like 'only the organisation%', 'a buyer does not manage the others';
  assert pg_temp.invite('bob@brand.test', null) like 'only a factory_admin%';
end $$;
select pg_temp.be('boss@brand.test');
do $$ declare o uuid := current_setting('t.org'); i uuid; ann uuid; begin
  select user_id into ann from public.list_buyer_members(o) where email = 'ann@brand.test' and role = 'buyer';
  assert ann is not null;
  assert (select count(*) from public.buyer_invites) = 0, 'a factory''s invites stay with the factory';
  assert pg_temp.invite('ann@brand.test', null) = 'already_buyer';
  assert pg_temp.invite('bob@brand.test', null) = 'ok';
  select id into i from public.buyer_invites;
  perform set_config('t.invite', i::text, true), pg_temp.be('ann@brand.test');
  assert pg_temp.try(format('select public.resend_buyer_invite(%L)', i)) = 'invite not found' and pg_temp.try(format('select public.revoke_buyer_invite(%L)', i)) = 'invite not found', 'outsiders learn nothing about an invite';
  perform pg_temp.be('boss@brand.test');
  assert public.resend_buyer_invite(i) = now() + interval '7 days';
  perform public.revoke_buyer_invite(i);
  assert pg_temp.try(format('select public.resend_buyer_invite(%L)', i)) = 'invite not found';
  assert pg_temp.try(format('select public.remove_buyer(%L, auth.uid())', o)) = 'own_role';
  perform public.remove_buyer(o, ann);
  assert not exists (select 1 from public.list_buyer_members(o) where user_id = ann);
  assert pg_temp.try('select public.remove_buyer(''b0000000-0000-4000-8000-000000000001'', auth.uid())') like 'only the organisation%', 'nor in another organisation';
end $$;
select pg_temp.be('bob@brand.test');
do $$ begin assert (select count(*) from public.my_invites()) = 0, 'a cancelled invite is gone'; end $$;
reset role;

-- another admin stays locked; an invite waits while its organisation is not verified
insert into public.buyer_org_members (user_id, buyer_org_id, role)
  select id, :'org', 'buyer' from auth.users where email = 'bob@brand.test';
select set_config('request.jwt.claims', '', true);
select user_id as bob from public.grant_buyer_admin(:'org', 'bob@brand.test') \gset
select pg_temp.be('boss@brand.test');
set local role authenticated;
select pg_temp.try(format('select public.remove_buyer(%L, %L)', :'org', :'bob')) = 'admin_role_locked' as locked \gset
\if :locked
\else
  do $$ begin assert false, 'another buyer admin is locked'; end $$;
\endif
reset role;
insert into auth.users (email, email_confirmed_at) values ('nobody@brand.test', now());
select pg_temp.be('nobody@brand.test');
do $$ begin assert (select count(*) from public.my_invites()) = 1; end $$;
select pg_temp.be('staff@test');
select public.review_buyer_org(:'org', false, 'closed');
select pg_temp.be('nobody@brand.test');
do $$ begin assert (select count(*) from public.my_invites()) = 0, 'no joining an organisation that was rejected'; end $$;
do $$ begin
  assert exists (select 1 from public.audit_log where entity = 'buyer_orgs' and action = 'update')
     and exists (select 1 from public.audit_log where entity = 'buyer_invites' and factory_id = 'f0000000-0000-4000-8000-000000000001'), 'all of it is logged';
end $$;
\echo '24_buyers: ok'
rollback;
