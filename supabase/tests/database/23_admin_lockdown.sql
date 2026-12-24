-- Admin roles are granted only in Supabase; member changes only through audited functions;
-- the drafter of a passport cannot approve it.
create function pg_temp.try(q text) returns text language plpgsql as $$
declare h text; begin
  execute q; return 'ok';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(nullif(h, ''), sqlerrm);
end $$;
create function pg_temp.act_as(n text) returns text language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-0000000000' || n, 'role', 'authenticated')::text, true);
$$;
grant execute on all functions in schema pg_temp to authenticated, service_role;
\set fa '''f0000000-0000-4000-8000-000000000001'''

-- ------------------------------------------------------------------ through the app: never an admin
set local role authenticated;
select pg_temp.act_as('08');   -- signed in, no role
do $$ declare q text; begin
  foreach q in array array[
    $q$select public.create_factory('Mine')$q$, $q$select public.create_buyer_org('Real Brand')$q$,
    $q$select public.admin_create_factory('Mine', 'BD', null, null, null, 'outsider@test')$q$,
    $q$select public.grant_factory_admin('f0000000-0000-4000-8000-000000000001', 'outsider@test')$q$,
    $q$select public.revoke_factory_admin('f0000000-0000-4000-8000-000000000001', 'admin.a@test')$q$,
    $q$select public.grant_buyer_admin('b0000000-0000-4000-8000-000000000001', 'outsider@test')$q$,
    $q$select public.create_buyer_org_admin('X', 'DE', 'x.test', 'outsider@test')$q$,
    $q$select public.confirmed_user('admin.a@test')$q$, $q$select public.is_database_admin()$q$,
    $q$insert into public.platform_admins (user_id) values (auth.uid())$q$, $q$select * from public.platform_admins$q$,
    $q$insert into public.factory_members (user_id, factory_id, role) values (auth.uid(), 'f0000000-0000-4000-8000-000000000001', 'factory_admin')$q$,
    $q$insert into public.buyer_org_members (user_id, buyer_org_id) values (auth.uid(), 'b0000000-0000-4000-8000-000000000001')$q$]
  loop
    assert pg_temp.try(q) like 'permission denied%', 'must be refused: ' || q;
  end loop;
  assert pg_temp.try($q$select public.list_members('f0000000-0000-4000-8000-000000000001')$q$) = 'factory not found', 'non-members see no members';
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', auth.uid(), 'merchandiser')$q$) like 'only a factory_admin%';
end $$;

select pg_temp.act_as('01');   -- factory admin of A
do $$ declare f constant uuid := 'f0000000-0000-4000-8000-000000000001'; e constant uuid := 'c0000000-0000-4000-8000-000000000002'; q text; begin
  foreach q in array array[
    $q$select public.invite_member('f0000000-0000-4000-8000-000000000001', 'new@test', 'factory_admin')$q$,
    $q$select public.invite_member('f0000000-0000-4000-8000-000000000001', 'outsider@test', 'factory_admin')$q$,
    $q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'factory_admin')$q$,
    $q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'merchandiser', '{factory_admin}')$q$]
  loop
    assert pg_temp.try(q) = 'admin_role_locked', 'admin roles are locked: ' || q;
  end loop;
  begin
    perform public.invite_member(f, 'new@test', 'factory_admin');
  exception when insufficient_privilege then assert sqlerrm = 'Admin roles are managed by the GreenThread team.'; end;
  foreach q in array array[
    $q$update public.factory_members set role = 'factory_admin'$q$, $q$update public.factory_members set extra_roles = '{factory_admin}'$q$,
    $q$delete from public.factory_members$q$, $q$update public.factory_invites set role = 'factory_admin'$q$,
    $q$insert into public.factory_invites (factory_id, email, role) values ('f0000000-0000-4000-8000-000000000001', 'x@test', 'merchandiser')$q$,
    $q$delete from public.factory_invites$q$, $q$update public.buyer_org_members set role = 'buyer_admin'$q$]
  loop
    assert pg_temp.try(q) like 'permission denied%', 'no direct writes: ' || q;
  end loop;
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', auth.uid(), 'merchandiser')$q$) = 'own_role';
  assert pg_temp.try($q$select public.remove_member('f0000000-0000-4000-8000-000000000001', auth.uid())$q$) = 'own_role';
end $$;
reset role;

-- even if a write grant came back one day, the trigger still refuses
grant insert, update, delete on public.factory_members, public.buyer_org_members to authenticated;
create policy t1 on public.factory_members for all to authenticated using (true) with check (true);
create policy t2 on public.buyer_org_members for all to authenticated using (true) with check (true);
set local role authenticated;
do $$ declare q text; begin
  foreach q in array array[
    $q$update public.factory_members set role = 'factory_admin' where user_id = 'c0000000-0000-4000-8000-000000000002'$q$,
    $q$update public.factory_members set extra_roles = '{factory_admin}' where user_id = 'c0000000-0000-4000-8000-000000000002'$q$,
    $q$update public.factory_members set role = 'merchandiser' where user_id = 'c0000000-0000-4000-8000-000000000006'$q$,
    $q$delete from public.factory_members where user_id = 'c0000000-0000-4000-8000-000000000006'$q$,
    $q$insert into public.factory_members (user_id, factory_id, role) values ('c0000000-0000-4000-8000-000000000008', 'f0000000-0000-4000-8000-000000000001', 'factory_admin')$q$,
    $q$update public.buyer_org_members set role = 'buyer_admin'$q$]
  loop
    assert pg_temp.try(q) = 'admin_role_locked', 'the trigger refuses: ' || q;
  end loop;
end $$;
reset role;
drop policy t1 on public.factory_members;
drop policy t2 on public.buyer_org_members;
revoke insert, update, delete on public.factory_members, public.buyer_org_members from authenticated;

-- ------------------------------------------------------------------ in Supabase: works and is logged
select set_config('request.jwt.claims', '', true);
do $$ declare f public.factories; b public.buyer_orgs; begin
  f := public.admin_create_factory('Second Knit', 'bd', 'Savar', null, null, 'Outsider@test');
  assert f.country = 'BD' and f.timezone = 'Asia/Dhaka';
  assert (select role = 'factory_admin' from public.factory_members where factory_id = f.id and user_id = 'c0000000-0000-4000-8000-000000000008');
  assert exists (select 1 from public.audit_log where factory_id = f.id and action = 'grant_admin' and diff ->> 'database_user' = session_user), 'grant is logged';
  assert pg_temp.try(format($q$select public.revoke_factory_admin(%L, 'outsider@test')$q$, f.id)) = 'a factory must keep at least one factory_admin';
  perform public.grant_factory_admin(f.id, 'energy.a@test');
  perform public.revoke_factory_admin(f.id, 'outsider@test');
  assert exists (select 1 from public.audit_log where factory_id = f.id and action = 'revoke_admin'), 'revoke is logged';
  assert pg_temp.try(format($q$select public.grant_factory_admin(%L, 'nobody@test')$q$, f.id)) like 'no account with a confirmed email%';
  insert into auth.users (email, email_confirmed_at) values ('unconfirmed@test', null);
  assert pg_temp.try(format($q$select public.grant_factory_admin(%L, 'unconfirmed@test')$q$, f.id)) like 'no account with a confirmed email%';

  b := public.create_buyer_org_admin('Brand GmbH', 'de', ' Brand.Example ', 'buyer@test');
  assert b.email_domain = 'brand.example' and (select role = 'buyer_admin' from public.buyer_org_members where buyer_org_id = b.id);
  assert exists (select 1 from public.audit_log where entity = 'buyer_org_members' and action = 'grant_admin' and diff ->> 'buyer_org_id' = b.id::text);
  insert into public.platform_admins (user_id) values ('c0000000-0000-4000-8000-000000000008');
  assert exists (select 1 from public.audit_log where entity = 'platform_admins' and action = 'grant_admin');
end $$;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$ begin assert pg_temp.try($q$select public.grant_factory_admin('f0000000-0000-4000-8000-000000000001', 'outsider@test')$q$) = 'ok', 'the service role may grant'; end $$;
reset role;

-- ------------------------------------------------------------------ members through the functions
select pg_temp.act_as('01');
set local role authenticated;
do $$ declare f constant uuid := 'f0000000-0000-4000-8000-000000000001'; e constant uuid := 'c0000000-0000-4000-8000-000000000002'; m public.factory_members; i uuid; begin
  assert (select count(*) from public.list_members(f)) >= 5 and exists (select 1 from public.list_members(f) where email = 'energy.a@test' and role = 'energy_manager');
  m := public.change_member_role(f, e, 'merchandiser', '{compliance_officer}');
  assert m.role = 'merchandiser' and m.extra_roles = '{compliance_officer}';
  m := public.change_member_role(f, e, 'compliance_officer', '{compliance_officer}');
  assert m.extra_roles = '{}', 'an extra role is not kept twice';
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'auditor')$q$) like 'auditor access needs%';
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'auditor', '{}', now() - interval '1 day')$q$) like 'the end date must%';
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'auditor', '{compliance_officer}', now() + interval '1 day')$q$) like 'only compliance_officer%';
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'merchandiser', '{energy_manager}')$q$) like 'only compliance_officer%';
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000006', 'merchandiser')$q$) = 'member not found', 'nobody from another factory';
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000006', 'merchandiser')$q$) like 'only a factory_admin%', 'nor in another factory';
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000008', 'merchandiser')$q$) = 'admin_role_locked', 'another admin is locked';
  assert pg_temp.try($q$select public.remove_member('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000008')$q$) = 'admin_role_locked';
  assert exists (select 1 from public.audit_log where entity = 'factory_members' and entity_id = e::text and action = 'update' and actor_id = auth.uid()), 'the change is logged with who made it';
  assert pg_temp.try($q$select public.invite_member('f0000000-0000-4000-8000-000000000001', 'energy.a@test', 'merchandiser')$q$) = 'already_member', 'inviting does not change a role';
  assert pg_temp.try($q$select public.invite_member('f0000000-0000-4000-8000-000000000001', 'expired.auditor.a@test', 'merchandiser')$q$) = 'ok', 'ended access can be given again';
  perform public.remove_member(f, e);
  assert not exists (select 1 from public.factory_members where user_id = e and factory_id = f);
  -- invites
  perform public.invite_member(f, 'later@test', 'merchandiser');
  select id into i from public.factory_invites where email = 'later@test';
  assert public.resend_invite(f, i) = now() + interval '7 days';
  perform public.revoke_invite(f, i);
  assert pg_temp.try(format($q$select public.revoke_invite('f0000000-0000-4000-8000-000000000001', %L)$q$, i)) = 'invite not found', 'cancelled once';
  assert pg_temp.try(format($q$select public.resend_invite('f0000000-0000-4000-8000-000000000001', %L)$q$, i)) = 'invite not found', 'and not renewed';
end $$;
select pg_temp.act_as('03');
do $$ begin
  assert (select count(*) from public.list_members('f0000000-0000-4000-8000-000000000001')) > 0, 'any member reads the list';
  assert (select count(*) from public.factory_invites) = 0, 'but not the invites';
  assert pg_temp.try($q$select public.remove_member('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000004')$q$) like 'only a factory_admin%';
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
do $$ begin assert pg_temp.try($q$insert into public.factory_invites (factory_id, email, role) values ('f0000000-0000-4000-8000-000000000001', 'x@test', 'factory_admin')$q$) like '%factory_invites_no_admin%', 'no invite carries an admin role'; end $$;
create function pg_temp.accept_all(e text) returns void language plpgsql as $$
declare i record; before text := current_setting('request.jwt.claims', true); begin
  perform set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = e), 'role', 'authenticated')::text, true);
  for i in select id from public.my_invites() loop perform public.answer_invite(i.id, true); end loop;
  perform set_config('request.jwt.claims', coalesce(before, ''), true);
end $$;
insert into auth.users (email) values ('later@test');
select pg_temp.accept_all('later@test');
do $$ begin
  assert not exists (select 1 from public.factory_members m join auth.users u on u.id = m.user_id where u.email = 'later@test'), 'a cancelled invite gives no role';
  assert (select accepted_at is null from public.factory_invites where email = 'later@test');
end $$;

-- ------------------------------------------------------------------ separation of duties
update public.factory_members set extra_roles = '{compliance_officer}' where user_id = 'c0000000-0000-4000-8000-000000000003';
insert into public.factory_members (user_id, factory_id, role, extra_roles) values
  ('c0000000-0000-4000-8000-000000000007', 'f0000000-0000-4000-8000-000000000001', 'merchandiser', '{compliance_officer}');
insert into public.passports (id, order_id, factory_id, version, status, payload, created_by) values
  ('9a000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000a1', :fa, 90, 'draft', '{"a": 1}', 'c0000000-0000-4000-8000-000000000003');
do $$ begin assert (select drafted_by = created_by from public.passports where version = 90); end $$;
create function pg_temp.review() returns text language sql as $$
  select pg_temp.try($q$select public.review_passport('9a000000-0000-4000-8000-000000000001', 'approve', 'fine')$q$) $$;
select set_config('app.reviewing', 'on', true);
update public.passports set status = 'in_review' where version = 90;
select pg_temp.act_as('03');
do $$ begin assert pg_temp.review() = 'own_passport', 'the drafter cannot approve: ' || pg_temp.review(); end $$;
-- someone else rewrote the draft: neither of them approves it
select set_config('app.reviewing', 'on', true);
update public.passports set status = 'draft' where version = 90;
select pg_temp.act_as('07');
update public.passports set payload = '{"a": 2}' where version = 90;
select set_config('app.reviewing', 'on', true);
update public.passports set status = 'in_review' where version = 90;
do $$ begin
  assert pg_temp.review() = 'own_passport', 'nor whoever rewrote it';
  perform pg_temp.act_as('03');
  assert pg_temp.review() = 'own_passport', 'nor the first drafter';
end $$;
select set_config('request.jwt.claims', '', true);
update public.factory_members set role = 'compliance_officer', valid_until = null where user_id = 'c0000000-0000-4000-8000-000000000004';
select pg_temp.act_as('04');
do $$ begin assert pg_temp.review() = 'ok', 'someone else can: ' || pg_temp.review(); end $$;
\echo '23_admin_lockdown: ok'
rollback;
