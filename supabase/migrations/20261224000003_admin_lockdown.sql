-- Admin lockdown (docs/greenthread-auth-roles-security-plan.md, Phase A).
--
-- Nobody becomes platform_admin, factory_admin or buyer_admin through the app. Those
-- roles are granted only in Supabase, by someone with database access (SQL Editor or
-- the service role):
--   select public.admin_create_factory('Demo Knit Ltd', 'BD', 'Gazipur', null, 'Asia/Dhaka', 'owner@example.com');
--   select public.grant_factory_admin('FACTORY-ID', 'person@example.com');
-- The database refuses every other attempt, also writes sent straight to the Supabase API.
-- Also here: audited functions for the other member changes (no direct writes any more)
-- and separation of duties: whoever drafted a passport cannot approve it.

-- ---------------------------------------------------------------------------
-- 1. Factories and buyer organisations are no longer self-made
-- ---------------------------------------------------------------------------
revoke execute on function public.create_factory, public.create_buyer_org from public, anon, authenticated;

alter table public.buyer_orgs add column email_domain text check (email_domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$');
alter table public.buyer_org_members add column role text not null default 'buyer' check (role in ('buyer_admin', 'buyer'));

-- ---------------------------------------------------------------------------
-- 2. The guard: admin rows change only from inside Supabase
-- ---------------------------------------------------------------------------
-- True for the SQL Editor, migrations and the service role. False for every app request
-- (PostgREST always sets the role of the token) and for Supabase Auth's own connection,
-- which runs claim_invites().
create or replace function public.is_database_admin()
returns boolean
language sql stable set search_path = ''
as $$
  select case when coalesce(auth.role(), '') = '' then session_user::text not in ('authenticator', 'supabase_auth_admin')
              else auth.role() = 'service_role' end;
$$;

create or replace function public.guard_admin_roles()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  was boolean := coalesce(o ->> 'role' in ('factory_admin', 'buyer_admin') or o -> 'extra_roles' ? 'factory_admin', false);
  now_admin boolean := coalesce(n ->> 'role' in ('factory_admin', 'buyer_admin') or n -> 'extra_roles' ? 'factory_admin', false);
begin
  if (was or now_admin) and not public.is_database_admin()
     -- deleting a person's account removes their rows (the last-admin guard still applies)
     and not (tg_op = 'DELETE' and coalesce(auth.role(), '') = '') then
    raise exception 'Admin roles are managed by the GreenThread team.'
      using errcode = 'insufficient_privilege', hint = 'admin_role_locked';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger factory_members_admin_guard before insert or update or delete on public.factory_members
  for each row execute function public.guard_admin_roles();
create trigger buyer_org_members_admin_guard before insert or update or delete on public.buyer_org_members
  for each row execute function public.guard_admin_roles();

-- An invite is claimed later, by Supabase Auth: it must never carry an admin role.
delete from public.factory_invites where role = 'factory_admin' and accepted_at is null;
alter table public.factory_invites add constraint factory_invites_no_admin check (role <> 'factory_admin') not valid;

-- ---------------------------------------------------------------------------
-- 3. Every admin grant and revoke is logged, with the database user who ran it
-- ---------------------------------------------------------------------------
create or replace function public.log_admin_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  r jsonb := coalesce(n, o);
  what text := case tg_table_name when 'platform_admins' then 'platform_admin' when 'factory_members' then 'factory_admin' else 'buyer_admin' end;
  was boolean := o is not null and coalesce(tg_table_name = 'platform_admins' or o ->> 'role' = what or o -> 'extra_roles' ? what, false);
  now_admin boolean := n is not null and coalesce(tg_table_name = 'platform_admins' or n ->> 'role' = what or n -> 'extra_roles' ? what, false);
begin
  if was is distinct from now_admin then
    insert into public.audit_log (factory_id, actor_id, action, entity, entity_id, diff)
    values ((r ->> 'factory_id')::uuid, public.current_actor(), case when now_admin then 'grant_admin' else 'revoke_admin' end,
            tg_table_name, r ->> 'user_id',
            jsonb_strip_nulls(jsonb_build_object('role', what, 'buyer_org_id', r -> 'buyer_org_id', 'database_user', session_user,
                                                 'request_role', nullif(auth.role(), ''))));
  end if;
  return null;
end;
$$;
create trigger factory_members_admin_log after insert or update or delete on public.factory_members
  for each row execute function public.log_admin_change();
create trigger buyer_org_members_admin_log after insert or update or delete on public.buyer_org_members
  for each row execute function public.log_admin_change();
create trigger platform_admins_admin_log after insert or update or delete on public.platform_admins
  for each row execute function public.log_admin_change();
create trigger audit_buyer_org_members after insert or update or delete on public.buyer_org_members
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------------------
-- 4. Admin functions, for the SQL Editor and the service role only
-- ---------------------------------------------------------------------------
-- The person must already have an account with a confirmed email.
create or replace function public.confirmed_user(p_email text)
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare u uuid;
begin
  select x.id into u from auth.users x where lower(x.email) = lower(trim(p_email)) and x.email_confirmed_at is not null;
  if u is null then
    raise exception 'no account with a confirmed email for %: the person signs up first', p_email using errcode = 'no_data_found';
  end if;
  return u;
end;
$$;

create or replace function public.grant_factory_admin(p_factory uuid, p_email text)
returns public.factory_members
language plpgsql security definer set search_path = ''
as $$
declare m public.factory_members;
begin
  insert into public.factory_members as x (user_id, factory_id, role)
  values (public.confirmed_user(p_email), p_factory, 'factory_admin')
  on conflict (user_id, factory_id) do update
    set role = 'factory_admin', valid_until = null, extra_roles = array_remove(x.extra_roles, 'factory_admin')
  returning * into m;
  return m;
end;
$$;

-- Takes the person's access to the factory away; invite them again for another role.
create or replace function public.revoke_factory_admin(p_factory uuid, p_email text)
returns public.factory_members
language plpgsql security definer set search_path = ''
as $$
declare m public.factory_members;
begin
  delete from public.factory_members x using auth.users u
   where u.id = x.user_id and lower(u.email) = lower(trim(p_email)) and x.factory_id = p_factory
     and (x.role = 'factory_admin' or 'factory_admin' = any (x.extra_roles))
  returning x.* into m;
  if m.user_id is null then
    raise exception '% is not an admin of this factory', p_email using errcode = 'no_data_found';
  end if;
  return m;
end;
$$;

create or replace function public.admin_create_factory(p_name text, p_country text, p_city text, p_mib_id text, p_timezone text,
                                                       p_admin_email text, p_id uuid default gen_random_uuid())
returns public.factories
language plpgsql security definer set search_path = ''
as $$
declare f public.factories;
begin
  insert into public.factories (id, name, country, city, mib_id, timezone)
  values (p_id, p_name, upper(coalesce(p_country, 'BD')), p_city, p_mib_id, coalesce(p_timezone, 'Asia/Dhaka'))
  returning * into f;
  perform public.grant_factory_admin(f.id, p_admin_email);
  return f;
end;
$$;

create or replace function public.grant_buyer_admin(p_buyer_org uuid, p_email text)
returns public.buyer_org_members
language plpgsql security definer set search_path = ''
as $$
declare m public.buyer_org_members;
begin
  insert into public.buyer_org_members (user_id, buyer_org_id, role)
  values (public.confirmed_user(p_email), p_buyer_org, 'buyer_admin')
  on conflict (user_id, buyer_org_id) do update set role = 'buyer_admin'
  returning * into m;
  return m;
end;
$$;

create or replace function public.create_buyer_org_admin(p_name text, p_country text, p_email_domain text, p_admin_email text)
returns public.buyer_orgs
language plpgsql security definer set search_path = ''
as $$
declare b public.buyer_orgs;
begin
  insert into public.buyer_orgs (name, country, email_domain) values (p_name, upper(p_country), lower(trim(p_email_domain)))
  returning * into b;
  perform public.grant_buyer_admin(b.id, p_admin_email);
  return b;
end;
$$;

revoke execute on function public.confirmed_user, public.grant_factory_admin, public.revoke_factory_admin, public.admin_create_factory,
  public.grant_buyer_admin, public.create_buyer_org_admin, public.guard_admin_roles, public.log_admin_change, public.is_database_admin
  from public, anon, authenticated;
grant execute on function public.confirmed_user, public.grant_factory_admin, public.revoke_factory_admin, public.admin_create_factory,
  public.grant_buyer_admin, public.create_buyer_org_admin to service_role;

-- ---------------------------------------------------------------------------
-- 5. Members and invites change only through these functions (audit_row logs each change)
-- ---------------------------------------------------------------------------
revoke insert, update, delete on public.factory_members, public.factory_invites, public.buyer_org_members from authenticated;
drop policy "admins insert members" on public.factory_members;
drop policy "admins update members" on public.factory_members;
drop policy "admins delete members" on public.factory_members;
drop policy "admins manage invites" on public.factory_invites;
create policy "admins read invites" on public.factory_invites for select to authenticated
  using (public.is_member(factory_id, array['factory_admin']));

alter table public.factory_invites add column revoked_at timestamptz;

create or replace function public.claim_invites()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.email_confirmed_at is null then
    return new;
  end if;
  with claimed as (
    update public.factory_invites set accepted_at = now()
     where email = lower(new.email) and accepted_at is null and revoked_at is null and expires_at > now()
    returning factory_id, role, valid_until, invited_by)
  insert into public.factory_members (user_id, factory_id, role, valid_until, invited_by)
  select new.id, c.factory_id, c.role, c.valid_until, c.invited_by from claimed c
  on conflict (user_id, factory_id) do nothing;
  return new;
end;
$$;

-- What a factory admin may hand out. Raises when the caller or the role is not allowed.
create or replace function public.check_member_grant(p_factory uuid, p_role public.member_role, p_valid_until timestamptz)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_member(p_factory, array['factory_admin']) then
    raise exception 'only a factory_admin can manage members' using errcode = 'insufficient_privilege';
  end if;
  if p_role = 'factory_admin' then
    raise exception 'Admin roles are managed by the GreenThread team.' using errcode = 'insufficient_privilege', hint = 'admin_role_locked';
  end if;
  if p_role = 'auditor' and p_valid_until is null then
    raise exception 'auditor access needs an end date (valid_until)' using errcode = 'check_violation';
  end if;
  if p_valid_until <= now() then
    raise exception 'the end date must be in the future' using errcode = 'check_violation';
  end if;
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
  perform public.check_member_grant(p_factory, p_role, p_valid_until);

  select u.id into uid from auth.users u where lower(u.email) = em and u.email_confirmed_at is not null;
  if uid is not null then
    -- access that has ended may be given again; a current member changes role in the list
    insert into public.factory_members as m (user_id, factory_id, role, valid_until, invited_by)
    values (uid, p_factory, p_role, p_valid_until, auth.uid())
    on conflict (user_id, factory_id) do update
      set role = excluded.role, extra_roles = '{}', valid_from = now(), valid_until = excluded.valid_until, invited_by = excluded.invited_by
      where m.valid_until <= now();
    if not found then
      raise exception 'this person is already a member; change their role in the member list'
        using errcode = 'check_violation', hint = 'already_member';
    end if;
    return jsonb_build_object('status', 'added', 'user_id', uid, 'role', p_role);
  end if;

  insert into public.factory_invites (factory_id, email, role, valid_until, invited_by)
  values (p_factory, em, p_role, p_valid_until, auth.uid())
  on conflict (factory_id, email) do update
    set role = excluded.role, valid_until = excluded.valid_until, accepted_at = null, revoked_at = null,
        invited_by = excluded.invited_by, expires_at = excluded.expires_at;
  return jsonb_build_object('status', 'invited', 'email', em, 'role', p_role);
end;
$$;

create or replace function public.revoke_invite(p_factory uuid, p_invite uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_member(p_factory, array['factory_admin']) then
    raise exception 'only a factory_admin can manage members' using errcode = 'insufficient_privilege';
  end if;
  update public.factory_invites set revoked_at = now()
   where id = p_invite and factory_id = p_factory and accepted_at is null and revoked_at is null;
  if not found then
    raise exception 'invite not found' using errcode = 'no_data_found';
  end if;
end;
$$;

-- Starts the 7 days again (GreenThread sends no invite emails: the admin sends the link).
create or replace function public.resend_invite(p_factory uuid, p_invite uuid)
returns timestamptz
language plpgsql security definer set search_path = ''
as $$
declare
  i public.factory_invites;
begin
  select * into i from public.factory_invites
   where id = p_invite and factory_id = p_factory and accepted_at is null and revoked_at is null;
  perform public.check_member_grant(p_factory, i.role, i.valid_until);
  update public.factory_invites set expires_at = now() + interval '7 days' where id = i.id returning * into i;
  if not found then
    raise exception 'invite not found' using errcode = 'no_data_found';
  end if;
  return i.expires_at;
end;
$$;

-- Names and emails of a factory's members, for its members: the browser never reads auth.users.
create or replace function public.list_members(p_factory uuid)
returns table (user_id uuid, email text, name text, role public.member_role, extra_roles public.member_role[],
               valid_until timestamptz, joined_at timestamptz, last_sign_in_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_member(p_factory) then
    raise exception 'factory not found' using errcode = 'no_data_found';
  end if;
  return query
    select m.user_id, u.email::text, coalesce(nullif(p.full_name, ''), nullif(u.raw_user_meta_data ->> 'name', '')),
           m.role, m.extra_roles, m.valid_until, m.created_at, u.last_sign_in_at
      from public.factory_members m
      join auth.users u on u.id = m.user_id
      left join public.profiles p on p.user_id = m.user_id
     where m.factory_id = p_factory
     order by m.role, u.email;
end;
$$;

-- Role, extra role and end date in one step. compliance_officer is the only extra role.
create or replace function public.change_member_role(p_factory uuid, p_user uuid, p_role public.member_role,
                                                     p_extra_roles public.member_role[] default '{}', p_valid_until timestamptz default null)
returns public.factory_members
language plpgsql security definer set search_path = ''
as $$
declare
  m public.factory_members;
  extra public.member_role[] := array_remove(coalesce(p_extra_roles, '{}'), p_role);
begin
  if 'factory_admin' = any (extra) then
    raise exception 'Admin roles are managed by the GreenThread team.' using errcode = 'insufficient_privilege', hint = 'admin_role_locked';
  end if;
  perform public.check_member_grant(p_factory, p_role, p_valid_until);
  if p_user = auth.uid() then
    raise exception 'you cannot change your own role' using errcode = 'insufficient_privilege', hint = 'own_role';
  end if;
  if not extra <@ array['compliance_officer']::public.member_role[] or (p_role = 'auditor' and cardinality(extra) > 0) then
    raise exception 'only compliance_officer can be an extra role, and not for an auditor' using errcode = 'check_violation';
  end if;
  update public.factory_members set role = p_role, extra_roles = extra, valid_until = p_valid_until
   where factory_id = p_factory and user_id = p_user returning * into m;
  if not found then
    raise exception 'member not found' using errcode = 'no_data_found';
  end if;
  return m;
end;
$$;

create or replace function public.remove_member(p_factory uuid, p_user uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_member(p_factory, array['factory_admin']) then
    raise exception 'only a factory_admin can manage members' using errcode = 'insufficient_privilege';
  end if;
  if p_user = auth.uid() then
    raise exception 'you cannot change your own role' using errcode = 'insufficient_privilege', hint = 'own_role';
  end if;
  delete from public.factory_members where factory_id = p_factory and user_id = p_user;
  if not found then
    raise exception 'member not found' using errcode = 'no_data_found';
  end if;
end;
$$;

revoke execute on function public.check_member_grant, public.revoke_invite, public.resend_invite, public.list_members,
  public.change_member_role, public.remove_member from public, anon, authenticated;
grant execute on function public.revoke_invite, public.resend_invite, public.list_members,
  public.change_member_role, public.remove_member to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Separation of duties: whoever drafted a passport cannot approve it
-- ---------------------------------------------------------------------------
-- created_by is the first drafter; allocating the order again rewrites the draft, so the
-- person who did that last is recorded too.
alter table public.passports add column drafted_by uuid references auth.users (id);
update public.passports set drafted_by = created_by where status::text in ('draft', 'in_review', 'approved');

create or replace function public.passport_drafter()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status::text = 'draft' and (tg_op = 'INSERT' or new.payload is distinct from old.payload) then
    new.drafted_by := coalesce(public.current_actor(), new.drafted_by, new.created_by);
  elsif tg_op = 'UPDATE' and new.status::text = 'approved' and old.status::text <> 'approved'
        and new.approved_by in (new.created_by, new.drafted_by) then
    raise exception 'the person who drafted a passport cannot approve it' using errcode = 'insufficient_privilege', hint = 'own_passport';
  end if;
  return new;
end;
$$;
create trigger passports_drafter before insert or update on public.passports
  for each row execute function public.passport_drafter();
revoke execute on function public.passport_drafter from public, anon, authenticated;
