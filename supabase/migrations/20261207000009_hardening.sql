-- Hardening from the Supabase security advisor (dev project, 2026-12-12).
--   * the membership helpers are for signed-in users and RLS policies only:
--     anonymous callers cannot execute them through /rest/v1/rpc
--   * trigger functions get a fixed, empty search_path
--   * pg_net lives in the extensions schema, not public (Supabase only; its
--     functions stay in the net schema, so call_core() is unchanged)

revoke execute on function public.is_member(uuid, text[]), public.is_buyer_of(uuid), public.current_buyer_org()
  from public, anon;
grant execute on function public.is_member(uuid, text[]), public.is_buyer_of(uuid), public.current_buyer_org()
  to authenticated, service_role;

alter function public.forbid_change() set search_path = '';
alter function public.touch_updated_at() set search_path = '';
alter function public.guard_passport() set search_path = '';

do $$
begin
  if exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace
              where e.extname = 'pg_net' and n.nspname = 'public') then
    -- pg_net does not support ALTER EXTENSION ... SET SCHEMA; nothing depends on it
    -- (call_core() calls net.http_post dynamically), so recreate it in extensions
    drop extension pg_net;
    create extension pg_net with schema extensions;
  end if;
end $$;
