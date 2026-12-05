-- Profiles: a user reads and changes only their own language.
\set ON_ERROR_STOP on
\echo '10_profiles: own profile only'

insert into public.profiles (user_id, preferred_language) values ('c0000000-0000-4000-8000-000000000006', 'en');

-- allowed: a user creates and updates their own profile
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
insert into public.profiles (user_id, preferred_language) values ('c0000000-0000-4000-8000-000000000002', 'bn');
update public.profiles set preferred_language = 'en' where user_id = 'c0000000-0000-4000-8000-000000000002';
do $$ declare ok boolean := false; n int; begin
  assert (select count(*) from public.profiles) = 1, 'sees only own profile';
  assert (select preferred_language from public.profiles) = 'en', 'updated';
  -- blocked: someone else's profile
  update public.profiles set preferred_language = 'bn' where user_id = 'c0000000-0000-4000-8000-000000000006';
  get diagnostics n = row_count;
  assert n = 0, 'cannot change another user''s language';
  begin
    insert into public.profiles (user_id) values ('c0000000-0000-4000-8000-000000000003');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'cannot create a profile for someone else';
  ok := false;
  begin
    update public.profiles set preferred_language = 'fr' where user_id = 'c0000000-0000-4000-8000-000000000002';
  exception when check_violation then ok := true; end;
  assert ok, 'only en or bn';
end $$;
reset role;
do $$ begin
  assert (select preferred_language from public.profiles where user_id = 'c0000000-0000-4000-8000-000000000006') = 'en', 'untouched';
end $$;
\echo '10_profiles: ok'
