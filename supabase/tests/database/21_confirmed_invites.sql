-- Auth phase 1: invites are claimed only by confirmed email addresses.
\set ON_ERROR_STOP on
\echo '21_confirmed_invites: a role only after the email is confirmed'
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- an account that has not confirmed its email yet
insert into auth.users (email, email_confirmed_at) values ('early@test', null);

set local role authenticated;
do $$ declare r jsonb; begin
  r := public.invite_member('f0000000-0000-4000-8000-000000000001', 'Late@test', 'merchandiser');
  assert r ->> 'status' = 'invited', 'unknown email gets an invite';
  r := public.invite_member('f0000000-0000-4000-8000-000000000001', 'early@test', 'energy_manager');
  assert r ->> 'status' = 'invited', 'an unconfirmed account is not added directly';
end $$;
reset role;

insert into auth.users (email, email_confirmed_at) values ('late@test', null);
do $$ begin
  assert not exists (select 1 from public.factory_members m join auth.users u on u.id = m.user_id
                      where u.email in ('early@test', 'late@test')), 'no role before the email is confirmed';
  assert (select count(*) from public.factory_invites where email in ('early@test', 'late@test') and accepted_at is null) = 2,
    'the invites still wait';
end $$;

-- another change to the account does not claim it either
update auth.users set created_at = now() where email = 'late@test';
do $$ begin
  assert not exists (select 1 from public.factory_members m join auth.users u on u.id = m.user_id where u.email = 'late@test'),
    'only the confirmation claims an invite';
end $$;

update auth.users set email_confirmed_at = now() where email in ('early@test', 'late@test');
do $$ begin
  assert (select m.role from public.factory_members m join auth.users u on u.id = m.user_id where u.email = 'early@test') = 'energy_manager'
     and (select m.role from public.factory_members m join auth.users u on u.id = m.user_id where u.email = 'late@test') = 'merchandiser',
    'confirming the email claims the invite with its role';
  assert not exists (select 1 from public.factory_invites where email in ('early@test', 'late@test') and accepted_at is null), 'invites are used';
end $$;

-- a confirmed account without an invite gets nothing
insert into auth.users (email, email_confirmed_at) values ('nobody@test', now());
do $$ begin
  assert not exists (select 1 from public.factory_members m join auth.users u on u.id = m.user_id where u.email = 'nobody@test'), 'no invite, no role';
end $$;

-- the trigger function cannot be called by users
do $$ begin
  assert not has_function_privilege('authenticated', 'public.claim_invites()', 'execute'), 'claim_invites is not callable';
end $$;
\echo '21_confirmed_invites: ok'
rollback;
