-- ml_models accepts 'fault'; factory models stay private to the factory's roles.
\set ON_ERROR_STOP on
\echo '06_ml_fault_models: fault kind, allowed and blocked roles'

insert into public.ml_models (id, factory_id, kind, version, algorithm) values
  ('e1000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'fault', 'v1', 'xgboost_classifier'),
  ('e1000000-0000-4000-8000-000000000002', null, 'fault', 'v1', 'xgboost_classifier');

do $$ declare ok boolean := false; begin
  begin
    insert into public.ml_models (factory_id, kind, version, algorithm) values (null, 'clustering', 'v1', 'x');
  exception when check_violation then ok := true; end;
  assert ok, 'unknown model kinds are still rejected';
end $$;

-- allowed: energy manager of factory A sees A's model and the global one
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.ml_models where kind = 'fault') = 2, 'energy manager reads factory and global fault models';
end $$;
reset role;

-- blocked: factory B's admin and A's merchandiser see only the global model
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.ml_models where kind = 'fault' and factory_id is not null) = 0, 'other factory blocked';
end $$;
reset role;
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.ml_models where kind = 'fault' and factory_id is not null) = 0, 'merchandiser blocked';
end $$;
reset role;
\echo '06_ml_fault_models: ok'
