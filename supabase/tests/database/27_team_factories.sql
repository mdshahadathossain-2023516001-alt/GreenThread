-- The GreenThread team (platform admin with the two-step code) creates factories and picks their admins; nobody else.
create function pg_temp.try(q text) returns text language plpgsql as $$
declare h text; begin
  execute q; return 'ok';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(nullif(h, ''), sqlerrm);
end $$;
create function pg_temp.act_as(n text, aal text default 'aal1') returns text language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-0000000000' || n, 'role', 'authenticated', 'aal', aal)::text, true);
$$;
create function pg_temp.calls() returns text[] language sql as $$
  select array[
    $q$select * from public.team_list_factories()$q$,
    $q$select public.team_create_factory('Mine', 'Dhaka', 'merch.a@test')$q$,
    $q$select public.team_add_factory_admin('f0000000-0000-4000-8000-000000000001', 'merch.a@test')$q$,
    $q$select public.team_remove_factory_admin('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001')$q$];
$$;
grant execute on all functions in schema pg_temp to anon, authenticated;
insert into auth.users (id, email, email_confirmed_at) values
  ('c0000000-0000-4000-8000-0000000000aa', 'team@test', now()), ('c0000000-0000-4000-8000-0000000000ab', 'late@test', null);
update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where email in ('merch.a@test', 'outsider@test', 'energy.a@test', 'buyer@test');
insert into public.platform_admins (user_id) values ('c0000000-0000-4000-8000-0000000000aa');

-- ------------------------------------------------------------------ everyone else is refused
set local role anon;
do $$ declare q text; begin
  foreach q in array pg_temp.calls() loop assert pg_temp.try(q) like 'permission denied%', 'signed out: ' || q; end loop;
end $$;
reset role;
set local role authenticated;
do $$ declare q text; n text; begin
  foreach n in array array['01', '02', '04', '06', '07', '08', 'aa'] loop   -- factory admins, members, a buyer, no role, and the team without the code
    perform pg_temp.act_as(n);
    foreach q in array pg_temp.calls() loop
      assert pg_temp.try(q) = 'only a platform admin can manage factories', n || ' must be refused: ' || q || ' got ' || pg_temp.try(q);
    end loop;
  end loop;
  perform pg_temp.act_as('01', 'aal2');
  assert pg_temp.try($q$select public.team_create_factory('Mine', 'Dhaka', 'merch.a@test')$q$) = 'only a platform admin can manage factories', 'the code alone is not enough';
end $$;
reset role;
insert into public.profiles (user_id) values ('c0000000-0000-4000-8000-0000000000aa') on conflict do nothing;
update public.profiles set status = 'suspended' where user_id = 'c0000000-0000-4000-8000-0000000000aa';
set local role authenticated;
do $$ declare q text; begin
  perform pg_temp.act_as('aa', 'aal2');
  foreach q in array pg_temp.calls() loop assert pg_temp.try(q) <> 'ok', 'a suspended team admin: ' || q; end loop;
end $$;
reset role;
update public.profiles set status = 'active' where user_id = 'c0000000-0000-4000-8000-0000000000aa';

-- ------------------------------------------------------------------ the team admin
insert into public.profiles (user_id) values ('c0000000-0000-4000-8000-000000000007') on conflict do nothing;
update public.profiles set status = 'restricted' where user_id = 'c0000000-0000-4000-8000-000000000007';
set local role authenticated;
select pg_temp.act_as('aa', 'aal2');
do $$ declare q text; f uuid; r record; begin
  -- still no direct writes, no other admin role, and the database-only functions stay closed
  foreach q in array array[
    $q$insert into public.factory_members (user_id, factory_id, role) values ('c0000000-0000-4000-8000-000000000008', 'f0000000-0000-4000-8000-000000000001', 'factory_admin')$q$,
    $q$insert into public.factories (name) values ('Mine')$q$, $q$delete from public.factories$q$,
    $q$insert into public.platform_admins (user_id) values ('c0000000-0000-4000-8000-000000000008')$q$,
    $q$select public.admin_create_factory('Mine', 'BD', null, null, null, 'outsider@test')$q$,
    $q$select public.grant_factory_admin('f0000000-0000-4000-8000-000000000001', 'team@test')$q$,
    $q$select public.check_new_factory_admin('outsider@test')$q$]
  loop
    assert pg_temp.try(q) like 'permission denied%', 'closed to the team admin too: ' || q || ' got ' || pg_temp.try(q);
  end loop;

  assert pg_temp.try($q$select public.team_create_factory('New Knit', 'Savar', 'nobody@test')$q$) = 'no_confirmed_account';
  assert pg_temp.try($q$select public.team_create_factory('New Knit', 'Savar', 'late@test')$q$) = 'no_confirmed_account';
  assert pg_temp.try($q$select public.team_create_factory('New Knit', 'Savar', null)$q$) = 'no_confirmed_account';
  assert pg_temp.try($q$select public.team_create_factory('New Knit', 'Savar', 'Team@test')$q$) = 'own_admin';
  assert pg_temp.try($q$select public.team_create_factory('New Knit', 'Savar', 'buyer@test')$q$) = 'account_not_active';
  assert pg_temp.try($q$select public.team_create_factory('  ', 'Savar', 'outsider@test')$q$) <> 'ok', 'needs a name';
  assert not exists (select 1 from public.team_list_factories() where name in ('New Knit', '')), 'a refusal leaves nothing behind';

  f := public.team_create_factory(' New Knit ', ' ', ' Outsider@test ');
  select * into r from public.team_list_factories() where id = f;
  assert r.name = 'New Knit' and r.city is null and r.country = 'BD' and r.members = 1 and r.admins -> 0 ->> 'email' = 'outsider@test', r::text;
  assert not exists (select 1 from public.factories where id = f), 'the team admin does not get into the factory itself';

  assert pg_temp.try(format($q$select public.team_add_factory_admin(%L, 'outsider@test')$q$, f)) = 'already_admin';
  assert pg_temp.try(format($q$select public.team_add_factory_admin(%L, 'team@test')$q$, f)) = 'own_admin';
  assert pg_temp.try($q$select public.team_add_factory_admin(gen_random_uuid(), 'outsider@test')$q$) = 'factory not found';
  assert pg_temp.try(format($q$select public.team_remove_factory_admin(%L, 'c0000000-0000-4000-8000-000000000008')$q$, f)) = 'last_admin';
  assert pg_temp.try(format($q$select public.team_remove_factory_admin(%L, 'c0000000-0000-4000-8000-000000000002')$q$, f)) = 'this person is not an admin of this factory';
  perform public.team_add_factory_admin(f, 'merch.a@test');
  perform public.team_remove_factory_admin(f, 'c0000000-0000-4000-8000-000000000008');
  select * into r from public.team_list_factories() where id = f;
  assert r.members = 1 and r.admins -> 0 ->> 'email' = 'merch.a@test' and jsonb_array_length(r.admins) = 1, r::text;

  -- a member with another role becomes admin; a member who is no admin is not removed here
  assert pg_temp.try($q$select public.team_remove_factory_admin('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002')$q$) = 'this person is not an admin of this factory';
  perform public.team_add_factory_admin('f0000000-0000-4000-8000-000000000001', 'energy.a@test');
  assert (select count(*) from public.admin_security_events('GRANT_ADMIN', 100) where actor = 'team@test' and email in ('outsider@test', 'merch.a@test', 'energy.a@test')) = 3, 'each grant shows who did it';
  assert (select count(*) from public.admin_security_events('REVOKE_ADMIN', 100) where actor = 'team@test' and email = 'outsider@test') = 1, 'and each removal';
end $$;

select pg_temp.act_as('02');
do $$ begin
  assert public.is_member('f0000000-0000-4000-8000-000000000001', array['factory_admin']), 'the new admin can work';
  assert pg_temp.try($q$select public.change_member_role('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000003', 'factory_admin')$q$) = 'admin_role_locked', 'but makes no admins';
end $$;
reset role;
\echo '27_team_factories: ok'
rollback;
