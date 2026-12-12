-- Plan 3, phase J: GreenThread MCP server, tool-call log.
-- Every MCP tool call is logged: who, which factory, which tool, how it ended and
-- how long it took. Inputs are stored only as a SHA-256 hash, so bill files and
-- factory data are never copied into the log. Calls refused for a factory the
-- user does not belong to are logged too (status not_permitted).

create table public.mcp_tool_calls (
  id          bigint generated always as identity primary key,
  user_id     uuid references auth.users (id) on delete set null,     -- null: anonymous (verify_passport)
  factory_id  uuid references public.factories (id) on delete cascade,
  tool        text not null check (tool in ('extract_bill', 'calculate_emissions', 'detect_anomalies', 'suggest_schedule',
                                            'generate_passport', 'verify_passport')),
  input_hash  text not null check (input_hash ~ '^[0-9a-f]{64}$'),
  status      text not null check (status in ('ok', 'not_permitted', 'unauthenticated', 'invalid', 'not_found', 'error')),
  duration_ms integer not null check (duration_ms >= 0),
  created_at  timestamptz not null default now()
);
create index mcp_tool_calls_factory_idx on public.mcp_tool_calls (factory_id, created_at desc);
create index mcp_tool_calls_user_idx on public.mcp_tool_calls (user_id, created_at desc);
alter table public.mcp_tool_calls enable row level security;
revoke all on public.mcp_tool_calls from anon, public;
grant select on public.mcp_tool_calls to authenticated;
grant all on public.mcp_tool_calls to service_role;

-- read: the factory's admins, auditors and compliance officers (as for audit_log), and
-- each user their own calls
create policy "factory admins, auditors, compliance officers read MCP calls" on public.mcp_tool_calls
  for select to authenticated
  using (factory_id is not null and public.is_member(factory_id, array['factory_admin', 'auditor', 'compliance_officer']));
create policy "users read their own MCP calls" on public.mcp_tool_calls
  for select to authenticated using (user_id = auth.uid());

-- append-only, like audit_log
create or replace function public.mcp_tool_calls_append_only()
returns trigger language plpgsql set search_path = ''
as $$ begin raise exception 'mcp_tool_calls is append-only' using errcode = 'insufficient_privilege'; end $$;
create trigger mcp_tool_calls_append_only before update or delete on public.mcp_tool_calls
  for each row execute function public.mcp_tool_calls_append_only();
