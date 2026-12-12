-- Plan 3 phase J: mcp_tool_calls is readable by the factory's admins, auditors and
-- compliance officers (and each user's own calls), written only by the service,
-- append-only, and stores inputs only as a hash.
\set ON_ERROR_STOP on
\echo '15_mcp: tool-call log'

insert into public.mcp_tool_calls (user_id, factory_id, tool, input_hash, status, duration_ms) values
  ('c0000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', 'calculate_emissions', repeat('a', 64), 'ok', 40),
  ('c0000000-0000-4000-8000-000000000006', 'f0000000-0000-4000-8000-000000000001', 'calculate_emissions', repeat('b', 64), 'not_permitted', 3),
  ('c0000000-0000-4000-8000-000000000006', 'f0000000-0000-4000-8000-000000000002', 'detect_anomalies', repeat('c', 64), 'ok', 12),
  (null, null, 'verify_passport', repeat('d', 64), 'ok', 25);

do $$ declare ok boolean := false; begin
  begin
    insert into public.mcp_tool_calls (tool, input_hash, status, duration_ms) values ('delete_everything', repeat('e', 64), 'ok', 1);
  exception when check_violation then ok := true; end;
  assert ok, 'only the six tools';
  ok := false;
  begin
    insert into public.mcp_tool_calls (tool, input_hash, status, duration_ms) values ('verify_passport', 'raw input text', 'ok', 1);
  exception when check_violation then ok := true; end;
  assert ok, 'inputs are stored only as a SHA-256 hash';
  ok := false;
  begin
    update public.mcp_tool_calls set status = 'ok' where status = 'not_permitted';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'append-only, even for the service';
end $$;

-- allowed: factory A's admin sees A's calls, including the refused call by B's admin
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.mcp_tool_calls) = 2, 'admin A sees A''s two calls';
  assert (select count(*) from public.mcp_tool_calls where status = 'not_permitted') = 1, 'the refused call is visible';
end $$;
reset role;

-- the energy manager sees only their own call; B's admin sees B's call and their own refused call
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  assert (select count(*) from public.mcp_tool_calls) = 1, 'own calls only';
  begin
    insert into public.mcp_tool_calls (tool, input_hash, status, duration_ms) values ('verify_passport', repeat('f', 64), 'ok', 1);
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'users cannot write the log';
end $$;
reset role;
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ begin assert (select count(*) from public.mcp_tool_calls) = 2, 'B admin: B''s call and own refused call'; end $$;
reset role;

-- blocked: anonymous callers read nothing
set local role anon;
do $$ declare ok boolean := false; begin
  begin
    perform count(*) from public.mcp_tool_calls;
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'anon cannot read the log';
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
\echo '15_mcp: ok'
