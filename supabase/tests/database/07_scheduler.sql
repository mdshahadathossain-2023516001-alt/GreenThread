-- Scheduler tables: who can read, write and decide plans.
\set ON_ERROR_STOP on
\echo '07_scheduler: flexible loads, tariffs, schedules'

-- the service role (core service) writes plans
insert into public.schedules (id, factory_id, date, solver_status, peak_kw_before, peak_kw_after) values
  ('5c000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', '2026-12-10', 'optimal', 200, 170),
  ('5c000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', '2026-12-11', 'optimal', 210, 180);
insert into public.schedule_jobs (schedule_id, factory_id, name, power_kw, start_at, end_at) values
  ('5c000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'Washer', 45,
   '2026-12-10 00:00+00', '2026-12-10 01:30+00');

-- allowed: the energy manager edits loads and tariffs and accepts a plan
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
insert into public.flexible_loads (factory_id, name, power_kw, duration_min, usual_start)
  values ('f0000000-0000-4000-8000-000000000001', 'Dryer', 30, 120, '11:00');
insert into public.tariffs (factory_id, name, peak_bdt_per_kwh, offpeak_bdt_per_kwh, demand_charge_bdt_per_kw, active)
  values ('f0000000-0000-4000-8000-000000000001', 'Test tariff', 14, 10.5, 90, false);
update public.schedules set status = 'accepted' where id = '5c000000-0000-4000-8000-000000000001';
do $$ begin
  assert (select count(*) from public.schedules) = 2, 'energy manager sees both plans';
  assert (select count(*) from public.schedule_jobs) = 1, 'and their jobs';
  assert (select decided_by from public.schedules where id = '5c000000-0000-4000-8000-000000000001')
         = 'c0000000-0000-4000-8000-000000000002', 'decision recorded with the actor';
end $$;
do $$ declare ok boolean := false; begin
  begin
    insert into public.schedules (factory_id, date, solver_status) values ('f0000000-0000-4000-8000-000000000001', '2026-12-12', 'x');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'only the core service creates plans';
end $$;
do $$ declare ok boolean := false; n int; begin
  update public.schedules set status = 'rejected' where id = '5c000000-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  assert n = 0, 'an accepted plan cannot be decided again';
  begin
    update public.schedules set peak_kw_after = 1 where id = '5c000000-0000-4000-8000-000000000002';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'plan figures are read-only for users';
end $$;
reset role;

-- blocked: the merchandiser cannot change loads and sees only the accepted plan
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; n int; begin
  assert (select count(*) from public.schedules) = 1, 'merchandiser sees the accepted plan only';
  assert (select count(*) from public.flexible_loads where name = 'Dryer') = 1, 'members can read loads';
  begin
    insert into public.flexible_loads (factory_id, name, power_kw, duration_min, usual_start)
      values ('f0000000-0000-4000-8000-000000000001', 'X', 1, 15, '01:00');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'merchandiser cannot add flexible loads';
  update public.schedules set status = 'accepted' where id = '5c000000-0000-4000-8000-000000000002';
  get diagnostics n = row_count;
  assert n = 0, 'merchandiser cannot accept plans';
end $$;
reset role;

-- blocked: another factory sees nothing
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.schedules) = 0, 'factory B sees no plans';
  assert (select count(*) from public.schedule_jobs) = 0, 'or jobs';
  assert (select count(*) from public.flexible_loads) = 0, 'or loads';
  assert (select count(*) from public.tariffs) = 0, 'or tariffs';
end $$;
reset role;

do $$ begin
  assert (select count(*) from public.audit_log where entity = 'schedules' and action = 'update') = 1, 'decision audited';
end $$;
\echo '07_scheduler: ok'
