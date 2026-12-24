-- Auth phase 3: account status, platform admins, and invites that expire.
--
--   active      normal use
--   restricted  signs in and reads; every change is refused
--   suspended   signed out everywhere; reads and changes nothing
--   banned      as suspended, with a different message
--
-- Enforced here, not only in the web app, because a signed-in person can also call
-- Supabase directly with their token, which stays valid for up to an hour.

-- ---------------------------------------------------------------------------
-- Status, platform admins, auth events
-- ---------------------------------------------------------------------------
-- A person without a profile row is active.
alter table public.profiles add column status text not null default 'active'
  check (status in ('active', 'restricted', 'suspended', 'banned'));

-- people may create their own row, but only with these columns
revoke insert on public.profiles from authenticated;
grant insert (user_id, preferred_language, full_name) on public.profiles to authenticated;
-- PUT /api/v1/profile is an upsert, which also sets user_id (to itself): without this
-- grant saving a language always failed. The policies still allow only one's own row.
grant update (user_id) on public.profiles to authenticated;

-- GreenThread's own staff. Not a factory role, and never written through the app: add one with SQL.
create table public.platform_admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from anon, authenticated;
grant all on public.platform_admins to service_role;

-- What happened to accounts. Phase 3 writes STATUS_CHANGED; phase 4 adds the others.
-- No foreign keys: the record outlives a deleted account. Never store a password,
-- a token or a full IP address here.
create table public.auth_events (
  id         bigint generated always as identity primary key,
  user_id    uuid,
  event      text not null check (event in ('USER_REGISTERED', 'USER_REGISTERED_GOOGLE', 'LOGIN_SUCCEEDED', 'LOGIN_FAILED',
               'LOGIN_BLOCKED', 'GOOGLE_LINKED', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET', 'INVITE_CLAIMED',
               'STATUS_CHANGED', 'SIGNED_OUT_ALL')),
  actor_id   uuid,
  detail     jsonb not null default '{}',
  ip_prefix  text,                          -- truncated to /24
  user_agent text check (length(user_agent) <= 400),
  created_at timestamptz not null default now()
);
create index auth_events_user on public.auth_events (user_id, created_at desc);
create trigger auth_events_append_only before update or delete on public.auth_events
  for each row execute function public.forbid_change();
alter table public.auth_events enable row level security;
revoke all on public.auth_events from anon, authenticated;
-- not `detail` or `actor_id`: they hold the internal reason and who decided
grant select (id, user_id, event, ip_prefix, user_agent, created_at) on public.auth_events to authenticated;
grant all on public.auth_events to service_role;
create policy "users read own auth events" on public.auth_events for select to authenticated using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Checks
-- ---------------------------------------------------------------------------
create or replace function public.my_account_status()
returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce((select p.status from public.profiles p where p.user_id = auth.uid()), 'active');
$$;

-- false for a suspended or banned account
create or replace function public.account_open()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select not exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.status in ('suspended', 'banned'));
$$;

create or replace function public.is_platform_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.platform_admins a where a.user_id = auth.uid()) and public.my_account_status() = 'active';
$$;

revoke execute on function public.my_account_status, public.account_open, public.is_platform_admin from public, anon;
grant execute on function public.my_account_status, public.account_open, public.is_platform_admin to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Reading: suspended and banned accounts get nothing
-- ---------------------------------------------------------------------------
-- As before, plus the status (written inline: this runs for every row a policy checks).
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
  );
$$;

create or replace function public.current_buyer_org()
returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.buyer_org_id from public.buyer_org_members m
  where m.user_id = auth.uid() and public.account_open()
  order by m.created_at
  limit 1;
$$;

create or replace function public.is_buyer_of(oid uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.account_open() and exists (
    select 1
    from public.buyer_access b
    join public.buyer_org_members m on m.buyer_org_id = b.buyer_org_id
    where b.order_id = oid and b.revoked_at is null and m.user_id = auth.uid()
  );
$$;

-- As before, plus the status.
create or replace function public.buyer_passport(p_order uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'order_id', p.order_id, 'version', p.version, 'status', p.status, 'published_at', p.published_at,
    'sha256', p.sha256, 'signature', p.signature, 'key_id', p.key_id, 'public_slug', p.public_slug,
    'share_fields', to_jsonb(a.share_fields),
    -- always: what the passport is about; the rest only when the factory ticked it
    'payload', (select jsonb_object_agg(k, v) from jsonb_each(p.payload) e(k, v)
                 where k in ('schema', 'method_version', 'provenance_version', 'order', 'passport') or k = any (a.share_fields)))
    from public.passports p
    join public.buyer_access a on a.order_id = p.order_id and a.revoked_at is null
    join public.buyer_org_members m on m.buyer_org_id = a.buyer_org_id and m.user_id = auth.uid()
   where p.order_id = p_order and p.status = 'published' and public.account_open()
   limit 1;
$$;

-- One extra rule on every table signed-in people can use. It covers rows that no
-- membership check protects, such as a person's own assistant chats. A new table
-- needs it too: supabase/tests/database/22_account_status.sql fails without it.
do $$
declare t record;
begin
  for t in select c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
              and has_any_column_privilege('authenticated', c.oid, 'select, insert, update')
  loop
    execute format('create policy "blocked accounts are shut out" on public.%I as restrictive for all to authenticated '
                   'using ((select public.account_open()))', t.relname);
  end loop;
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'objects') then
    execute 'create policy "blocked accounts are shut out" on storage.objects as restrictive for all to authenticated '
            'using ((select public.account_open()))';
    execute 'create policy "restricted accounts add no files" on storage.objects as restrictive for insert to authenticated '
            'with check ((select public.my_account_status()) = ''active'')';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Writing: only active accounts change data
-- ---------------------------------------------------------------------------
-- A trigger, so it also holds inside security definer functions and for service
-- routines that act for a person (app.actor_id, e.g. publishing a passport). Jobs and
-- meter ingestion have no actor and are not affected.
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
  end if;
  return null;
end;
$$;
revoke execute on function public.guard_account_write from public, anon, authenticated;

do $$
declare t record;
begin
  for t in select c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
              -- a restricted person may still change their language; the rest are the system's own records
              and c.relname not in ('profiles', 'platform_admins', 'auth_events', 'rate_limits', 'mcp_tool_calls')
  loop
    execute format('create trigger account_must_be_active before insert or update or delete on public.%I '
                   'for each statement execute function public.guard_account_write()', t.relname);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Platform admins: list people, change a status
-- ---------------------------------------------------------------------------
create or replace function public.set_account_status(p_user uuid, p_status text, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  before text;
  why text := btrim(coalesce(p_reason, ''));
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform admin can change an account''s status' using errcode = 'insufficient_privilege';
  end if;
  if p_status is null or p_status not in ('active', 'restricted', 'suspended', 'banned') then
    raise exception 'unknown status' using errcode = 'check_violation';
  end if;
  if length(why) not between 3 and 500 then
    raise exception 'give a reason of 3 to 500 characters' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user) then
    raise exception 'user not found' using errcode = 'no_data_found';
  end if;
  if exists (select 1 from public.platform_admins a where a.user_id = p_user) then   -- includes yourself
    raise exception 'a platform admin''s status cannot be changed here' using errcode = 'check_violation';
  end if;

  insert into public.profiles (user_id) values (p_user) on conflict (user_id) do nothing;
  select p.status into before from public.profiles p where p.user_id = p_user for update;
  if before <> p_status then
    update public.profiles set status = p_status where user_id = p_user;
    insert into public.auth_events (user_id, event, actor_id, detail)
    values (p_user, 'STATUS_CHANGED', auth.uid(), jsonb_build_object('from', before, 'to', p_status, 'reason', why));
  end if;
  if p_status in ('suspended', 'banned') then
    delete from auth.sessions s where s.user_id = p_user;   -- signs out every device; refresh tokens go with it
  end if;
  return jsonb_build_object('user_id', p_user, 'status', p_status, 'previous', before);
end;
$$;

create or replace function public.admin_list_users(p_search text default null, p_status text default null,
                                                   p_limit integer default 25, p_offset integer default 0)
returns table (user_id uuid, email text, name text, status text, email_confirmed boolean, platform_admin boolean,
               memberships jsonb, created_at timestamptz, last_sign_in_at timestamptz,
               status_reason text, status_changed_at timestamptz, total bigint)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare q text := lower(btrim(coalesce(p_search, '')));
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform admin can list accounts' using errcode = 'insufficient_privilege';
  end if;
  return query
  with people as (
    select u.id, u.email::text as email,
           coalesce(nullif(p.full_name, ''), u.raw_user_meta_data ->> 'name', u.raw_user_meta_data ->> 'full_name') as name,
           coalesce(p.status, 'active') as status, u.email_confirmed_at is not null as confirmed, u.created_at, u.last_sign_in_at
      from auth.users u left join public.profiles p on p.user_id = u.id
  ), hits as (
    select x.*, count(*) over () as total from people x
     where (q = '' or strpos(lower(coalesce(x.email, '') || ' ' || coalesce(x.name, '')), q) > 0)
       and (p_status is null or x.status = p_status)
     order by x.created_at desc, x.id
     limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0)
  )
  select h.id, h.email, h.name, h.status, h.confirmed,
         exists (select 1 from public.platform_admins a where a.user_id = h.id),
         coalesce((select jsonb_agg(jsonb_build_object('name', m.name, 'role', m.role) order by m.name, m.role) from (
             select f.name, fm.role::text as role from public.factory_members fm join public.factories f on f.id = fm.factory_id
              where fm.user_id = h.id and (fm.valid_until is null or fm.valid_until > now())
             union all
             select b.name, 'buyer' from public.buyer_org_members bm join public.buyer_orgs b on b.id = bm.buyer_org_id
              where bm.user_id = h.id) m), '[]'::jsonb),
         h.created_at, h.last_sign_in_at, e.detail ->> 'reason', e.created_at, h.total
    from hits h
    left join lateral (select ev.detail, ev.created_at from public.auth_events ev
                        where ev.user_id = h.id and ev.event = 'STATUS_CHANGED' order by ev.id desc limit 1) e on true
   order by h.created_at desc, h.id;
end;
$$;

revoke execute on function public.set_account_status, public.admin_list_users from public, anon;
grant execute on function public.set_account_status, public.admin_list_users to authenticated;

-- ---------------------------------------------------------------------------
-- Invites expire after 7 days; inviting the same address again renews it
-- ---------------------------------------------------------------------------
alter table public.factory_invites add column expires_at timestamptz not null default now() + interval '7 days';

create or replace function public.claim_invites()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.email_confirmed_at is null then
    return new;
  end if;
  insert into public.factory_members (user_id, factory_id, role, valid_until, invited_by)
  select new.id, i.factory_id, i.role, i.valid_until, i.invited_by
    from public.factory_invites i
   where i.email = lower(new.email) and i.accepted_at is null and i.expires_at > now()
  on conflict (user_id, factory_id) do nothing;
  update public.factory_invites set accepted_at = now()
   where email = lower(new.email) and accepted_at is null and expires_at > now();
  return new;
end;
$$;

create or replace function public.invite_member(p_factory uuid, p_email text, p_role public.member_role,
                                                p_valid_until timestamptz default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid;
  em text := lower(trim(p_email));
begin
  if not public.is_member(p_factory, array['factory_admin']) then
    raise exception 'only a factory_admin can invite members' using errcode = 'insufficient_privilege';
  end if;
  if p_role = 'auditor' and p_valid_until is null then
    raise exception 'auditor access needs an end date (valid_until)' using errcode = 'check_violation';
  end if;

  select u.id into uid from auth.users u where lower(u.email) = em and u.email_confirmed_at is not null;
  if uid is not null then
    insert into public.factory_members (user_id, factory_id, role, valid_until, invited_by)
    values (uid, p_factory, p_role, p_valid_until, auth.uid())
    on conflict (user_id, factory_id) do update
      set role = excluded.role, valid_until = excluded.valid_until;
    return jsonb_build_object('status', 'added', 'user_id', uid, 'role', p_role);
  end if;

  insert into public.factory_invites (factory_id, email, role, valid_until, invited_by)
  values (p_factory, em, p_role, p_valid_until, auth.uid())
  on conflict (factory_id, email) do update
    set role = excluded.role, valid_until = excluded.valid_until, accepted_at = null,
        invited_by = excluded.invited_by, expires_at = excluded.expires_at;
  return jsonb_build_object('status', 'invited', 'email', em, 'role', p_role);
end;
$$;
