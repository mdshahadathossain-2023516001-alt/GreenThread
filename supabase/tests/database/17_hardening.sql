-- Security advisor hardening: membership helpers are not callable anonymously,
-- trigger functions have a fixed search_path, RLS keeps working for signed-in users.
\set ON_ERROR_STOP on
\echo '17_hardening: helper execute grants, search_path'

-- blocked: anonymous callers cannot execute the membership helpers
set local role anon;
do $$
declare ok boolean;
begin
  ok := false;
  begin perform public.is_member('f0000000-0000-4000-8000-000000000001');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'anon cannot call is_member';
  ok := false;
  begin perform public.is_buyer_of('00000000-0000-4000-8000-0000000000a1');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'anon cannot call is_buyer_of';
  ok := false;
  begin perform public.current_buyer_org();
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'anon cannot call current_buyer_org';
  -- public reference data still reads without the helpers
  assert (select count(*) from public.emission_factors) > 0, 'anon still reads emission factors';
end $$;
reset role;

-- allowed: a signed-in member calls the helper and RLS policies that use it still work
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.is_member('f0000000-0000-4000-8000-000000000001'), 'admin A is a member';
  assert not public.is_member('f0000000-0000-4000-8000-000000000002'), 'admin A is not a member of B';
  assert (select count(*) from public.factories) = 1, 'RLS through is_member still filters';
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$ begin
  assert (select bool_and(coalesce(array_to_string(proconfig, ','), '') like '%search_path=%') from pg_proc
           where pronamespace = 'public'::regnamespace and proname in ('forbid_change', 'touch_updated_at', 'guard_passport')),
    'trigger functions have a fixed search_path';
end $$;
\echo '17_hardening: ok'
