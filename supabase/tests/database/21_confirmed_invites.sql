-- An invite gives a role only when its owner, with a confirmed email, accepts it.
\set ON_ERROR_STOP on
\echo '21_confirmed_invites: a role only after the confirmed owner accepts'
create function pg_temp.be(e text) returns text language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = e), 'role', 'authenticated')::text, true);
$$;
create function pg_temp.role_of(e text) returns text language sql security definer as $$
  select string_agg(m.role::text, ',') from public.factory_members m join auth.users u on u.id = m.user_id where u.email = e;
$$;
create function pg_temp.answer(yes boolean) returns text language plpgsql as $$
begin
  perform public.answer_invite((select id from public.my_invites() limit 1), yes);
  return 'ok';
exception when others then return sqlerrm; end $$;
grant execute on all functions in schema pg_temp to authenticated;
insert into auth.users (email, email_confirmed_at) values ('early@test', null), ('has.account@test', now());

select pg_temp.be('admin.a@test');
set local role authenticated;
do $$ declare e text; f constant uuid := 'f0000000-0000-4000-8000-000000000001'; begin
  foreach e in array array['late@test', 'early@test', 'has.account@test'] loop
    assert public.invite_member(f, e, 'merchandiser') = jsonb_build_object('status', 'invited', 'email', e, 'role', 'merchandiser'),
      'the same answer with, without and before confirming an account: ' || e;
  end loop;
  assert pg_temp.role_of('has.account@test') is null, 'nobody is added without agreeing';
  assert (select count(*) from public.my_invites()) = 0, 'the admin does not see them as their own';
  assert pg_temp.answer(true) = 'invite not found';
end $$;
reset role;
insert into auth.users (email, email_confirmed_at) values ('late@test', null);

select pg_temp.be('early@test');
set local role authenticated;
do $$ begin
  assert (select count(*) from public.my_invites()) = 0, 'an unconfirmed email sees no invite';
end $$;
reset role;
update auth.users set email_confirmed_at = now() where email in ('early@test', 'late@test');
do $$ begin assert pg_temp.role_of('early@test') is null and pg_temp.role_of('late@test') is null, 'confirming alone gives no role'; end $$;

set local role authenticated;
do $$ declare i uuid; begin
  assert (select kind = 'factory' and role = 'merchandiser' and org_name is not null from public.my_invites());
  select id into i from public.my_invites();
  perform pg_temp.be('late@test');
  begin
    perform public.answer_invite(i, true);
    assert false, 'someone else''s invite';
  exception when no_data_found then null; end;
  assert pg_temp.answer(false) = 'ok' and pg_temp.role_of('late@test') is null, 'declining gives nothing';
  assert pg_temp.answer(true) = 'invite not found', 'a declined invite is gone';
  perform pg_temp.be('early@test');
  assert pg_temp.answer(true) = 'ok' and pg_temp.role_of('early@test') = 'merchandiser', 'accepting gives the role';
  assert pg_temp.answer(true) = 'invite not found', 'used once';
  perform pg_temp.be('has.account@test');
  assert pg_temp.answer(true) = 'ok' and pg_temp.role_of('has.account@test') = 'merchandiser';
end $$;
reset role;
\echo '21_confirmed_invites: ok'
rollback;
