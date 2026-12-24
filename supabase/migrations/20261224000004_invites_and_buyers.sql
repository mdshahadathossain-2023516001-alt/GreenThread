-- Phase B of docs/greenthread-auth-roles-security-plan.md: the invited person accepts in the
-- app, an admin gets the same answer for every email (finding 4), and buyer organisations are
-- verified by GreenThread before anyone is invited to one (finding 5).

-- ---------------------------------------------------------------------------
-- 1. Buyer organisations: verified or rejected by a platform admin
-- ---------------------------------------------------------------------------
alter table public.buyer_orgs
  add column verified_at timestamptz,
  add column verified_by uuid references auth.users (id) on delete set null,
  add column rejected_at timestamptz,
  add column review_note text,
  add constraint buyer_orgs_one_decision check (verified_at is null or (rejected_at is null and email_domain is not null));
create trigger audit_buyer_orgs after insert or update or delete on public.buyer_orgs
  for each row execute function public.audit_row();

-- signed-in people see the name and the verified mark, not who decided or why
revoke select on public.buyer_orgs from authenticated;
grant select (id, name, country, email_domain, verified_at, created_at) on public.buyer_orgs to authenticated;

create or replace function public.admin_list_buyer_orgs()
returns table (id uuid, name text, country text, email_domain text, verified_at timestamptz, rejected_at timestamptz,
               review_note text, created_at timestamptz, members bigint, admins text[])
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform admin can list buyer organisations' using errcode = 'insufficient_privilege';
  end if;
  return query
    select b.id, b.name, b.country, b.email_domain, b.verified_at, b.rejected_at, b.review_note, b.created_at,
           count(m.user_id), coalesce(array_agg(u.email::text order by u.email) filter (where m.role = 'buyer_admin'), '{}')
      from public.buyer_orgs b
      left join public.buyer_org_members m on m.buyer_org_id = b.id
      left join auth.users u on u.id = m.user_id
     group by b.id
     order by (b.verified_at is null and b.rejected_at is null) desc, b.name;
end;
$$;

-- p_email_domain fills in or corrects the domain of an organisation made before it was recorded.
create or replace function public.review_buyer_org(p_buyer_org uuid, p_verified boolean, p_note text default null, p_email_domain text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  why text := nullif(btrim(coalesce(p_note, '')), '');
  dom text := nullif(lower(btrim(coalesce(p_email_domain, ''))), '');
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform admin can verify a buyer organisation' using errcode = 'insufficient_privilege';
  end if;
  if p_verified is null or length(why) > 500 or (not p_verified and coalesce(length(why), 0) < 3) then
    raise exception 'give a reason of 3 to 500 characters' using errcode = 'check_violation';
  end if;
  if p_verified and coalesce(dom, (select b.email_domain from public.buyer_orgs b where b.id = p_buyer_org)) is null
     and exists (select 1 from public.buyer_orgs b where b.id = p_buyer_org) then
    raise exception 'an organisation needs its email domain before it is verified' using errcode = 'check_violation', hint = 'buyer_domain_missing';
  end if;
  update public.buyer_orgs
     set email_domain = coalesce(dom, email_domain), review_note = why, verified_by = auth.uid(),
         verified_at = case when p_verified then now() end, rejected_at = case when not p_verified then now() end
   where id = p_buyer_org;
  if not found then
    raise exception 'buyer organisation not found' using errcode = 'no_data_found';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Buyer invites
-- ---------------------------------------------------------------------------
create table public.buyer_invites (
  id           uuid primary key default gen_random_uuid(),
  buyer_org_id uuid not null references public.buyer_orgs (id) on delete cascade,
  -- the inviting factory; null when the organisation's own admin invites
  factory_id   uuid references public.factories (id) on delete cascade,
  email        text not null check (email = lower(email)),
  invited_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '7 days',
  accepted_at  timestamptz,
  revoked_at   timestamptz,
  unique nulls not distinct (buyer_org_id, factory_id, email)
);
create index buyer_invites_waiting on public.buyer_invites (email) where accepted_at is null and revoked_at is null;
create index buyer_invites_factory on public.buyer_invites (factory_id);
alter table public.buyer_invites enable row level security;
revoke all on public.buyer_invites from anon, authenticated;
grant select on public.buyer_invites to authenticated;

create or replace function public.is_buyer_admin(p_buyer_org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.account_open() and exists (
    select 1 from public.buyer_org_members m
     where m.buyer_org_id = p_buyer_org and m.user_id = auth.uid() and m.role = 'buyer_admin');
$$;

create policy "inviters read buyer invites" on public.buyer_invites for select to authenticated
  using (case when factory_id is null then public.is_buyer_admin(buyer_org_id)
              else public.is_member(factory_id, array['factory_admin', 'merchandiser']) end);
create policy "blocked accounts are shut out" on public.buyer_invites as restrictive for all to authenticated
  using ((select public.account_open()));
create trigger account_must_be_active before insert or update or delete on public.buyer_invites
  for each statement execute function public.guard_account_write();
create trigger audit_buyer_invites after insert or update or delete on public.buyer_invites
  for each row execute function public.audit_row();

-- Raises unless the caller may invite this email: the factory's admin or merchandiser, or the
-- organisation's own admin when p_factory is null.
create or replace function public.check_buyer_invite(p_buyer_org uuid, p_factory uuid, p_email text)
returns void
language plpgsql stable security definer set search_path = ''
as $$
declare b public.buyer_orgs;
begin
  if not (case when p_factory is null then public.is_buyer_admin(p_buyer_org)
               else public.is_member(p_factory, array['factory_admin', 'merchandiser']) end) then
    raise exception 'only a factory_admin, a merchandiser or the organisation''s own admin can invite buyers' using errcode = 'insufficient_privilege';
  end if;
  select * into b from public.buyer_orgs where id = p_buyer_org;
  if b.id is null then
    raise exception 'buyer organisation not found' using errcode = 'no_data_found';
  end if;
  if b.verified_at is null then
    raise exception 'GreenThread has not verified this buyer organisation yet' using errcode = 'check_violation', hint = 'buyer_unverified';
  end if;
  if p_email !~ '^[^@\s]+@[^@\s]+$' or split_part(p_email, '@', 2) <> b.email_domain then
    raise exception 'the email must end in @%', b.email_domain using errcode = 'check_violation', hint = 'buyer_domain';
  end if;
end;
$$;

-- Always the same answer: a factory never learns who has an account or is already a buyer.
create or replace function public.invite_buyer(p_buyer_org uuid, p_email text, p_factory uuid default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare em text := lower(btrim(p_email));
begin
  perform public.check_buyer_invite(p_buyer_org, p_factory, em);
  -- the organisation's admin sees its members anyway
  if p_factory is null and exists (select 1 from public.buyer_org_members m join auth.users u on u.id = m.user_id
                                    where m.buyer_org_id = p_buyer_org and lower(u.email) = em) then
    raise exception 'this person is already in the organisation' using errcode = 'check_violation', hint = 'already_buyer';
  end if;
  insert into public.buyer_invites (buyer_org_id, factory_id, email, invited_by) values (p_buyer_org, p_factory, em, auth.uid())
  on conflict (buyer_org_id, factory_id, email) do update
    set invited_by = excluded.invited_by, expires_at = excluded.expires_at, accepted_at = null, revoked_at = null;
  return jsonb_build_object('status', 'invited', 'email', em);
end;
$$;

create or replace function public.resend_buyer_invite(p_invite uuid)
returns timestamptz
language plpgsql security definer set search_path = ''
as $$
declare i public.buyer_invites;
begin
  select * into i from public.buyer_invites x where x.id = p_invite and x.accepted_at is null and x.revoked_at is null
     and case when x.factory_id is null then public.is_buyer_admin(x.buyer_org_id)
              else public.is_member(x.factory_id, array['factory_admin', 'merchandiser']) end;
  if i.id is null then
    raise exception 'invite not found' using errcode = 'no_data_found';
  end if;
  perform public.check_buyer_invite(i.buyer_org_id, i.factory_id, i.email);
  update public.buyer_invites set expires_at = now() + interval '7 days' where id = i.id returning * into i;
  return i.expires_at;
end;
$$;

create or replace function public.revoke_buyer_invite(p_invite uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.buyer_invites i set revoked_at = now()
   where i.id = p_invite and i.accepted_at is null and i.revoked_at is null
     and case when i.factory_id is null then public.is_buyer_admin(i.buyer_org_id)
              else public.is_member(i.factory_id, array['factory_admin', 'merchandiser']) end;
  if not found then
    raise exception 'invite not found' using errcode = 'no_data_found';
  end if;
end;
$$;

create or replace function public.list_buyer_members(p_buyer_org uuid)
returns table (user_id uuid, email text, name text, role text, joined_at timestamptz, last_sign_in_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_buyer_admin(p_buyer_org) then
    raise exception 'only the organisation''s admin can manage its buyers' using errcode = 'insufficient_privilege';
  end if;
  return query
    select m.user_id, u.email::text, coalesce(nullif(p.full_name, ''), nullif(u.raw_user_meta_data ->> 'name', '')), m.role::text,
           m.created_at, u.last_sign_in_at
      from public.buyer_org_members m
      join auth.users u on u.id = m.user_id
      left join public.profiles p on p.user_id = m.user_id
     where m.buyer_org_id = p_buyer_org
     order by m.role::text desc, u.email;
end;
$$;

create or replace function public.remove_buyer(p_buyer_org uuid, p_user uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_buyer_admin(p_buyer_org) then
    raise exception 'only the organisation''s admin can manage its buyers' using errcode = 'insufficient_privilege';
  end if;
  if p_user = auth.uid() then
    raise exception 'you cannot change your own role' using errcode = 'insufficient_privilege', hint = 'own_role';
  end if;
  delete from public.buyer_org_members where buyer_org_id = p_buyer_org and user_id = p_user;   -- the guard refuses other admins
  if not found then
    raise exception 'member not found' using errcode = 'no_data_found';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. The invited person accepts (or declines) in the app
-- ---------------------------------------------------------------------------
-- Confirming an email no longer gives a role by itself.
drop trigger on_auth_user_created_claim_invites on auth.users;
drop trigger on_auth_user_confirmed_claim_invites on auth.users;
drop function public.claim_invites();

create or replace function public.invite_member(p_factory uuid, p_email text, p_role public.member_role,
                                                p_valid_until timestamptz default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare em text := lower(btrim(p_email));
begin
  perform public.check_member_grant(p_factory, p_role, p_valid_until);
  -- the admin sees the member list anyway; access that has ended may be given again
  if exists (select 1 from public.factory_members m join auth.users u on u.id = m.user_id
              where m.factory_id = p_factory and lower(u.email) = em and (m.valid_until is null or m.valid_until > now())) then
    raise exception 'this person is already a member; change their role in the member list'
      using errcode = 'check_violation', hint = 'already_member';
  end if;
  insert into public.factory_invites (factory_id, email, role, valid_until, invited_by)
  values (p_factory, em, p_role, p_valid_until, auth.uid())
  on conflict (factory_id, email) do update
    set role = excluded.role, valid_until = excluded.valid_until, accepted_at = null, revoked_at = null,
        invited_by = excluded.invited_by, expires_at = excluded.expires_at;
  return jsonb_build_object('status', 'invited', 'email', em, 'role', p_role);
end;
$$;

-- The caller's email, once confirmed.
create or replace function public.my_confirmed_email()
returns text
language sql stable security definer set search_path = ''
as $$
  select lower(u.email) from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null and public.account_open();
$$;

create or replace function public.my_invites()
returns table (id uuid, kind text, org_name text, role text, valid_until timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select i.id, 'factory', f.name, i.role::text, i.valid_until, i.expires_at
    from public.factory_invites i join public.factories f on f.id = i.factory_id
   where i.email = public.my_confirmed_email() and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
     and (i.valid_until is null or i.valid_until > now())
  union all
  -- two factories may invite the same person to one organisation: shown once
  (select distinct on (i.buyer_org_id) i.id, 'buyer', b.name, 'buyer', null::timestamptz, i.expires_at
     from public.buyer_invites i join public.buyer_orgs b on b.id = i.buyer_org_id
    where i.email = public.my_confirmed_email() and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
      and b.verified_at is not null
      and not exists (select 1 from public.buyer_org_members m where m.buyer_org_id = i.buyer_org_id and m.user_id = auth.uid())
    order by i.buyer_org_id, i.expires_at desc);
$$;

create or replace function public.answer_invite(p_invite uuid, p_accept boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v record;
  fi public.factory_invites;
  org uuid;
begin
  -- my_invites() is the whole rule: this person's confirmed email, waiting, not expired
  select * into v from public.my_invites() m where m.id = p_invite;
  if v.id is null or p_accept is null then
    raise exception 'invite not found' using errcode = 'no_data_found';
  end if;
  if v.kind = 'factory' then
    update public.factory_invites i
       set accepted_at = case when p_accept then now() end, revoked_at = case when not p_accept then now() end
     where i.id = p_invite and i.accepted_at is null and i.revoked_at is null returning * into fi;
    if not found then   -- cancelled or used a moment ago
      raise exception 'invite not found' using errcode = 'no_data_found';
    end if;
    if p_accept then
      insert into public.factory_members as m (user_id, factory_id, role, valid_until, invited_by)
      values (auth.uid(), fi.factory_id, fi.role, fi.valid_until, fi.invited_by)
      on conflict (user_id, factory_id) do update
        set role = excluded.role, extra_roles = '{}', valid_from = now(), valid_until = excluded.valid_until, invited_by = excluded.invited_by
        where m.valid_until <= now();
    end if;
    return jsonb_build_object('kind', 'factory', 'factory_id', case when p_accept then fi.factory_id end);
  end if;
  update public.buyer_invites i set revoked_at = case when not p_accept then now() end, accepted_at = case when p_accept then now() end
   where i.id = p_invite and i.accepted_at is null and i.revoked_at is null returning i.buyer_org_id into org;
  if not found then
    raise exception 'invite not found' using errcode = 'no_data_found';
  end if;
  -- the answer also covers other factories' invites to the same organisation
  update public.buyer_invites i set revoked_at = case when not p_accept then now() end, accepted_at = case when p_accept then now() end
   where i.buyer_org_id = org and i.email = public.my_confirmed_email() and i.accepted_at is null and i.revoked_at is null;
  if p_accept then
    insert into public.buyer_org_members (user_id, buyer_org_id, role) values (auth.uid(), org, 'buyer') on conflict do nothing;
  end if;
  return jsonb_build_object('kind', 'buyer', 'buyer_org_id', case when p_accept then org end);
end;
$$;

revoke execute on function public.admin_list_buyer_orgs, public.review_buyer_org, public.is_buyer_admin, public.check_buyer_invite,
  public.invite_buyer, public.resend_buyer_invite, public.revoke_buyer_invite, public.list_buyer_members, public.remove_buyer,
  public.my_confirmed_email, public.my_invites, public.answer_invite from public, anon, authenticated;
grant execute on function public.admin_list_buyer_orgs, public.review_buyer_org, public.is_buyer_admin,
  public.invite_buyer, public.resend_buyer_invite, public.revoke_buyer_invite, public.list_buyer_members, public.remove_buyer,
  public.my_invites, public.answer_invite to authenticated;
