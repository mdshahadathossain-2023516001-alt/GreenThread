-- API helper RPCs: meter registration, token rotation, dashboard summary.
\set ON_ERROR_STOP on
\echo '05_api_helpers: register_meter, rotate_gateway_token, emissions_summary'

select public.rollup_hourly('2026-11-01 04:00+00', '2026-11-01 06:00+00');

select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ declare m public.meters; n integer; begin
  m := public.register_meter('f0000000-0000-4000-8000-000000000001', 'New DB', 'grid_electricity', 'kWh',
                             encode(sha256('gt_secret'::bytea), 'hex'), '10000000-0000-4000-8000-000000000001', 'MB-99', 50);
  assert m.name = 'New DB' and m.max_per_minute = 50, 'meter created';
  n := public.rotate_gateway_token(m.id, encode(sha256('gt_secret2'::bytea), 'hex'));
  assert n = 1, 'old token revoked';
end $$;
do $$ declare r record; n integer; begin
  select count(*) into n from public.emissions_summary('f0000000-0000-4000-8000-000000000001',
    '2026-11-01 00:00+00', '2026-11-02 00:00+00', array['line', 'source', 'hour']);
  assert n = 2, format('two line-hours, got %s', n);
  select * into r from public.emissions_summary('f0000000-0000-4000-8000-000000000001',
    '2026-11-01 00:00+00', '2026-11-02 00:00+00', array['day']);
  assert abs(r.kg_co2e - 240 * 0.62) < 1e-9, 'day total';
  assert r.bucket_start = '2026-10-31 18:00+00', 'day bucket starts at Dhaka midnight';
  assert abs(r.metered_share - 200.0 / 240) < 1e-9 and abs(r.filled_share - 40.0 / 240) < 1e-9, 'quality shares';
end $$;
reset role;

do $$ begin
  assert (select count(*) from public.gateway_tokens t join public.meters m on m.id = t.meter_id
           where m.name = 'New DB' and t.revoked_at is null) = 1, 'exactly one active token';
end $$;

select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  begin
    perform public.register_meter('f0000000-0000-4000-8000-000000000001', 'X', 'grid_electricity', 'kWh', repeat('a', 64));
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'energy manager cannot register meters';
  ok := false;
  begin
    perform count(*) from public.gateway_tokens;
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'token hashes are not readable by clients';
end $$;
reset role;

select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.emissions_summary('f0000000-0000-4000-8000-000000000001',
            '2026-11-01 00:00+00', '2026-11-02 00:00+00', array['day'])) = 0, 'other tenant gets nothing from the summary';
end $$;
reset role;

\echo '05_api_helpers: ok'
rollback;
