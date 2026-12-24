-- Sign-in security: every sign-in is recorded, failed ones are limited, two-step sign-in is
-- enforced by the database, and a person can sign out of every device.

-- ---------------------------------------------------------------------------
-- 1. Two-step sign-in. Whoever set it up needs a session that passed the code ("aal2");
--    a password alone, or a stolen token from before the code, reads and changes nothing.
--    Platform admins must have it.
-- ---------------------------------------------------------------------------
create or replace function public.session_passed_code()
returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal' = 'aal2', false);
$$;

create or replace function public.mfa_ok()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.session_passed_code()
      or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status::text = 'verified');
$$;

-- as before, plus the code; every table's "blocked accounts are shut out" policy asks this
create or replace function public.account_open()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.mfa_ok()
     and not exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.status in ('suspended', 'banned'));
$$;

create or replace function public.is_member(fid uuid, roles text[] default null)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.factory_members m
    where m.factory_id = fid
      and m.user_id = auth.uid()
      and m.valid_from <= now()
      and (m.valid_until is null or m.valid_until > now())
      and (roles is null or m.role::text = any (roles) or m.extra_roles::text[] && roles)
      and not exists (select 1 from public.profiles p where p.user_id = m.user_id and p.status in ('suspended', 'banned'))
      and public.mfa_ok()
  );
$$;

create or replace function public.is_platform_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.platform_admins a where a.user_id = auth.uid())
     and public.my_account_status() = 'active' and public.session_passed_code();
$$;

-- For the menu: a platform admin without the code sees the links, and is asked to set it up.
create or replace function public.platform_admin_needs_code()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.platform_admins a where a.user_id = auth.uid()) and not public.session_passed_code();
$$;

create or replace function public.guard_account_write()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare s text;
begin
  select p.status into s from public.profiles p where p.user_id = public.current_actor() and p.status <> 'active';
  if s = 'restricted' then
    raise exception 'Your account is restricted.' using errcode = 'insufficient_privilege', hint = 'account_restricted';
  elsif s is not null then
    raise exception 'Your account is blocked.' using errcode = 'insufficient_privilege', hint = 'account_blocked';
  elsif auth.uid() is not null and not public.mfa_ok() then
    raise exception 'Enter the code from your authenticator app first.' using errcode = 'insufficient_privilege', hint = 'mfa_required';
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Records. Triggers on Supabase Auth's own tables, so a sign-in is recorded however it was
--    made. A failure here must never stop anyone signing in, hence the exception blocks.
-- ---------------------------------------------------------------------------
alter table public.auth_events drop constraint auth_events_event_check;
alter table public.auth_events add constraint auth_events_event_check check (event in (
  'USER_REGISTERED', 'USER_REGISTERED_GOOGLE', 'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'LOGIN_BLOCKED', 'GOOGLE_LINKED',
  'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET', 'INVITE_CLAIMED', 'STATUS_CHANGED', 'SIGNED_OUT_ALL', 'MFA_ENABLED', 'MFA_REMOVED'));
create index auth_events_recent on public.auth_events (created_at desc);
create index auth_events_failed on public.auth_events (ip_prefix, created_at) where event = 'LOGIN_FAILED';
create index audit_log_admin_grants on public.audit_log (at desc) where action in ('grant_admin', 'revoke_admin');

-- 203.0.113.9 -> 203.0.113.0/24; IPv6 -> /48. Never the full address.
create or replace function public.ip_prefix(p_ip text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare a inet;
begin
  a := host(trim(p_ip)::inet)::inet;
  return network(set_masklen(a, case family(a) when 4 then 24 else 48 end))::text;
exception when others then
  return null;
end;
$$;

create or replace function public.record_auth_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) else '{}' end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) else '{}' end;
  who uuid := coalesce(n ->> 'user_id', o ->> 'user_id', n ->> 'id')::uuid;
  what text[] := '{}';
begin
  if tg_table_name = 'users' and tg_op = 'INSERT' then
    what := array[case when n -> 'raw_app_meta_data' ->> 'provider' = 'google' then 'USER_REGISTERED_GOOGLE' else 'USER_REGISTERED' end];
  elsif tg_table_name = 'users' then
    if n ->> 'recovery_sent_at' is distinct from o ->> 'recovery_sent_at' and n ->> 'recovery_sent_at' is not null then
      what := what || 'PASSWORD_RESET_REQUESTED'::text;
    end if;
    if n ->> 'encrypted_password' is distinct from o ->> 'encrypted_password' and coalesce(n ->> 'encrypted_password', '') <> '' then
      what := what || 'PASSWORD_RESET'::text;
    end if;
  elsif tg_table_name = 'identities' then
    if n ->> 'provider' = 'google' and exists (select 1 from auth.users u where u.id = who and u.raw_app_meta_data ->> 'provider' is distinct from 'google') then
      what := array['GOOGLE_LINKED'];
    end if;
  elsif tg_table_name = 'mfa_factors' then
    if n ->> 'status' = 'verified' and o ->> 'status' is distinct from 'verified' then
      what := array['MFA_ENABLED'];
    elsif tg_op = 'DELETE' and o ->> 'status' = 'verified' then
      what := array['MFA_REMOVED'];
    end if;
  elsif tg_table_name = 'sessions' then
    what := array[case when exists (select 1 from public.profiles p where p.user_id = who and p.status in ('suspended', 'banned'))
                       then 'LOGIN_BLOCKED' else 'LOGIN_SUCCEEDED' end];
  end if;
  insert into public.auth_events (user_id, event, ip_prefix, user_agent)
  select who, w, public.ip_prefix(n ->> 'ip'), left(n ->> 'user_agent', 400) from unnest(what) w;
  return null;
exception when others then
  raise warning 'auth event not recorded: %', sqlerrm;
  return null;
end;
$$;

create trigger record_registered after insert on auth.users for each row execute function public.record_auth_change();
create trigger record_password after update of encrypted_password, recovery_sent_at on auth.users
  for each row execute function public.record_auth_change();
create trigger record_session after insert on auth.sessions for each row execute function public.record_auth_change();
create trigger record_identity after insert on auth.identities for each row execute function public.record_auth_change();
create trigger record_factor after insert or update or delete on auth.mfa_factors for each row execute function public.record_auth_change();

create or replace function public.record_invite_claimed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.auth_events (user_id, event, detail)
  values (auth.uid(), 'INVITE_CLAIMED', jsonb_build_object('factory_id', new.factory_id, 'role', new.role));
  return null;
end;
$$;
create trigger record_invite_claimed after update of accepted_at on public.factory_invites
  for each row when (old.accepted_at is null and new.accepted_at is not null) execute function public.record_invite_claimed();

-- ---------------------------------------------------------------------------
-- 3. Failed sign-ins: 10 for one email, or 50 in all, from one network in 15 minutes.
--    Supabase Auth does not tell the database about a wrong password, so the sign-in page
--    reports it. The network address comes from the request, not from the page: reporting
--    false failures can only lock out the network that sends them. Supabase Auth's own
--    limits also apply to anyone who skips the page.
-- ---------------------------------------------------------------------------
create table public.login_attempts (
  id         bigint generated always as identity primary key,
  email_hash bytea not null,
  ip_prefix  text,
  created_at timestamptz not null default now()
);
create index login_attempts_recent on public.login_attempts (ip_prefix, created_at);
alter table public.login_attempts enable row level security;
revoke all on public.login_attempts from public, anon, authenticated;

create or replace function public.request_ip_prefix()
returns text
language sql stable set search_path = ''
as $$
  -- Supabase's own edge sets cf-connecting-ip; the others are for a local stack
  select public.ip_prefix(coalesce(h ->> 'cf-connecting-ip', h ->> 'x-real-ip', split_part(h ->> 'x-forwarded-for', ',', 1)))
    from (select nullif(current_setting('request.headers', true), '')::jsonb as h) x;
$$;

create or replace function public.login_allowed(p_email text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select count(*) < 50 and count(*) filter (where a.email_hash = sha256(convert_to(lower(btrim(p_email)), 'UTF8'))) < 10
    from public.login_attempts a
   where a.ip_prefix is not distinct from public.request_ip_prefix() and a.created_at > now() - interval '15 minutes';
$$;

-- The answer is the same whether or not the email has an account.
create or replace function public.login_failed(p_email text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  net text := public.request_ip_prefix();
  who uuid;
  agent text := left(nullif(current_setting('request.headers', true), '')::jsonb ->> 'user-agent', 400);
begin
  if p_email is null or length(p_email) > 320 or not public.login_allowed(p_email) then
    return false;
  end if;
  insert into public.login_attempts (email_hash, ip_prefix) values (sha256(convert_to(lower(btrim(p_email)), 'UTF8')), net);
  select u.id into who from auth.users u where lower(u.email) = lower(btrim(p_email)) limit 1;
  insert into public.auth_events (user_id, event, ip_prefix, user_agent) values (who, 'LOGIN_FAILED', net, agent);
  if public.login_allowed(p_email) then
    return true;
  end if;
  insert into public.auth_events (user_id, event, ip_prefix, user_agent, detail)
  values (who, 'LOGIN_BLOCKED', net, agent, '{"reason": "too_many_attempts"}');
  return false;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Sign out of every device; end sessions unused for 7 days
-- ---------------------------------------------------------------------------
create or replace function public.sign_out_everywhere()
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = 'insufficient_privilege';
  end if;
  delete from auth.sessions s where s.user_id = auth.uid();
  insert into public.auth_events (user_id, event, ip_prefix) values (auth.uid(), 'SIGNED_OUT_ALL', public.request_ip_prefix());
end;
$$;

create or replace function public.end_stale_sessions()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare n integer;
begin
  delete from auth.sessions s where greatest(s.created_at, s.refreshed_at at time zone 'UTC') < now() - interval '7 days';
  get diagnostics n = row_count;
  delete from public.login_attempts a where a.created_at < now() - interval '1 day';
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. The Security screen (platform admins)
-- ---------------------------------------------------------------------------
create or replace function public.admin_security_alerts()
returns table (ip_prefix text, failures bigint, accounts bigint, first_at timestamptz, last_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform admin can see this' using errcode = 'insufficient_privilege';
  end if;
  return query
  select x.net, count(*), count(distinct x.user_id), min(x.created_at), max(x.created_at)
    from (select coalesce(e.ip_prefix, '?') as net, e.user_id, e.created_at,
                 count(*) over (partition by e.ip_prefix order by e.created_at range between interval '15 minutes' preceding and current row) as run
            from public.auth_events e where e.event = 'LOGIN_FAILED' and e.created_at > now() - interval '24 hours') x
   group by x.net having max(x.run) > 20
   order by max(x.created_at) desc;
end;
$$;

-- p_event: one kind; null: everything except ordinary sign-ins and sign-ups
create or replace function public.admin_security_events(p_event text default null, p_limit integer default 25, p_offset integer default 0)
returns table (at timestamptz, event text, email text, actor text, detail jsonb, ip_prefix text, total bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform admin can see this' using errcode = 'insufficient_privilege';
  end if;
  return query
  with x as (
    select e.created_at, e.event, e.user_id, e.actor_id, e.detail, e.ip_prefix from public.auth_events e
     where e.event = p_event
        or (p_event is null and e.event in ('LOGIN_FAILED', 'LOGIN_BLOCKED', 'STATUS_CHANGED', 'MFA_REMOVED', 'SIGNED_OUT_ALL'))
    union all
    select l.at, upper(l.action), l.entity_id::uuid, l.actor_id, l.diff, null from public.audit_log l
     where l.action in ('grant_admin', 'revoke_admin') and (p_event is null or upper(l.action) = p_event)
  )
  select x.created_at, x.event, u.email::text, coalesce(a.email::text, x.detail ->> 'database_user'), x.detail - 'database_user' - 'request_role', x.ip_prefix, count(*) over ()
    from x left join auth.users u on u.id = x.user_id left join auth.users a on a.id = x.actor_id
   order by x.created_at desc
   limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Who may call what
-- ---------------------------------------------------------------------------
revoke execute on function public.session_passed_code, public.mfa_ok, public.platform_admin_needs_code, public.ip_prefix, public.record_auth_change,
  public.record_invite_claimed, public.request_ip_prefix, public.login_allowed, public.login_failed, public.sign_out_everywhere,
  public.end_stale_sessions, public.admin_security_alerts, public.admin_security_events from public, anon, authenticated;
grant execute on function public.login_allowed, public.login_failed to anon, authenticated;
grant execute on function public.session_passed_code, public.mfa_ok, public.platform_admin_needs_code, public.sign_out_everywhere,
  public.admin_security_alerts, public.admin_security_events to authenticated;
grant execute on function public.session_passed_code, public.mfa_ok, public.end_stale_sessions to service_role;

do $$
begin
  -- a helper Supabase adds to hosted projects; nobody needs to call it (security advisor)
  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'revoke execute on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('end_stale_sessions', '30 20 * * *', 'select public.end_stale_sessions()');
  end if;
end $$;
