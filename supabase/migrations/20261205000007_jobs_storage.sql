-- Scheduled jobs (pg_cron + pg_net) and Storage buckets.
-- Both blocks are skipped on a plain Postgres without these extensions, so the
-- schema and SQL tests also run outside Supabase.

-- ---------------------------------------------------------------------------
-- Jobs
-- ---------------------------------------------------------------------------
-- Calls the core FastAPI service. URL and key live in app_settings (service-only)
-- or, preferably, Supabase Vault; set them once per environment:
--   insert into app_settings values ('core_url', 'https://core.example.com'), ('core_api_key', '...');
create or replace function public.call_core(p_path text, p_body jsonb default '{}'::jsonb)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_url text := (select value from public.app_settings where key = 'core_url');
  v_key text := (select value from public.app_settings where key = 'core_api_key');
  v_id bigint;
begin
  if v_url is null or v_key is null then
    raise warning 'core_url / core_api_key not configured; skipping %', p_path;
    return null;
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 300000)'
    into v_id
    using v_url || p_path, p_body,
          jsonb_build_object('Content-Type', 'application/json', 'X-Core-Key', v_key);
  return v_id;
end;
$$;
revoke execute on function public.call_core from public, anon, authenticated;

create or replace function public.cleanup_rate_limits()
returns void
language sql security definer set search_path = ''
as $$
  delete from public.rate_limits where window_start < now() - interval '1 day';
$$;
revoke execute on function public.cleanup_rate_limits from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
  end if;

  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- every hour at :05, roll up the previous hour
    perform cron.schedule('rollup_hourly', '5 * * * *',
      $job$select public.rollup_hourly(date_trunc('hour', now()) - interval '1 hour', date_trunc('hour', now()))$job$);
    -- nightly 02:00 Asia/Dhaka = 20:00 UTC: forecasts, anomalies, recommendations
    perform cron.schedule('run_ml', '0 20 * * *', $job$select public.call_core('/jobs/nightly')$job$);
    -- weekly retraining, Sunday 03:00 Asia/Dhaka
    perform cron.schedule('retrain_ml', '0 21 * * 6', $job$select public.call_core('/jobs/retrain')$job$);
    -- daily meter heartbeat, 09:00 Asia/Dhaka
    perform cron.schedule('meter_heartbeat', '0 3 * * *', $job$select public.check_meter_heartbeat()$job$);
    -- weekly passport export to Storage (Edge Function), Monday 04:00 Asia/Dhaka
    perform cron.schedule('export_passports', '0 22 * * 0', $job$select public.call_core('/jobs/export-passports')$job$);
    perform cron.schedule('cleanup_rate_limits', '17 * * * *', $job$select public.cleanup_rate_limits()$job$);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Storage: bills (private), reports (private), models (private), exports (private)
-- Object paths start with the factory_id so policies can check membership.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values
      ('bills', 'bills', false), ('reports', 'reports', false),
      ('models', 'models', false), ('exports', 'exports', false)
    on conflict (id) do nothing;

    execute $p$
      create policy "energy roles upload bills" on storage.objects for insert to authenticated
        with check (bucket_id = 'bills'
          and public.is_member(((storage.foldername(name))[1])::uuid, array['factory_admin', 'energy_manager']))
    $p$;
    execute $p$
      create policy "energy roles read bills" on storage.objects for select to authenticated
        using (bucket_id = 'bills'
          and public.is_member(((storage.foldername(name))[1])::uuid, array['factory_admin', 'energy_manager', 'auditor']))
    $p$;
    execute $p$
      create policy "factory roles write reports" on storage.objects for insert to authenticated
        with check (bucket_id = 'reports'
          and public.is_member(((storage.foldername(name))[1])::uuid, array['factory_admin', 'merchandiser']))
    $p$;
    execute $p$
      create policy "factory roles read reports" on storage.objects for select to authenticated
        using (bucket_id = 'reports'
          and public.is_member(((storage.foldername(name))[1])::uuid, array['factory_admin', 'merchandiser', 'auditor']))
    $p$;
  end if;
end $$;
