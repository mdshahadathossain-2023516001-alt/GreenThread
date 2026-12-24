-- Everyone who signs up is a buyer: a factory shares an order with a person's email address,
-- and that person sees it once the email is confirmed. Buyer organisations need no admin,
-- verification or invites any more; what was shared with one stays shared.

-- ---------------------------------------------------------------------------
-- 1. No buyer admins, verification or buyer invites
-- ---------------------------------------------------------------------------
drop function public.invite_buyer(uuid, text, uuid), public.resend_buyer_invite(uuid), public.revoke_buyer_invite(uuid),
  public.check_buyer_invite(uuid, uuid, text), public.list_buyer_members(uuid), public.remove_buyer(uuid, uuid),
  public.admin_list_buyer_orgs(), public.review_buyer_org(uuid, boolean, text, text),
  public.create_buyer_org_admin(text, text, text, text), public.grant_buyer_admin(uuid, text);

create or replace function public.my_invites()
returns table (id uuid, kind text, org_name text, role text, valid_until timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select i.id, 'factory', f.name, i.role::text, i.valid_until, i.expires_at
    from public.factory_invites i join public.factories f on f.id = i.factory_id
   where i.email = public.my_confirmed_email() and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
     and (i.valid_until is null or i.valid_until > now());
$$;

create or replace function public.answer_invite(p_invite uuid, p_accept boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare fi public.factory_invites;
begin
  -- my_invites() is the whole rule: this person's confirmed email, waiting, not expired
  if p_accept is not null and exists (select 1 from public.my_invites() m where m.id = p_invite) then
    update public.factory_invites i
       set accepted_at = case when p_accept then now() end, revoked_at = case when not p_accept then now() end
     where i.id = p_invite and i.accepted_at is null and i.revoked_at is null returning * into fi;
  end if;
  if fi.id is null then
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
end;
$$;

drop table public.buyer_invites;
drop function public.is_buyer_admin(uuid);
drop trigger buyer_org_members_admin_guard on public.buyer_org_members;
drop trigger buyer_org_members_admin_log on public.buyer_org_members;
alter table public.buyer_org_members drop column role;
alter table public.buyer_orgs drop column verified_at, drop column verified_by, drop column rejected_at, drop column review_note, drop column email_domain;

-- ---------------------------------------------------------------------------
-- 2. An order is shared with one person's email (or, as before, an organisation)
-- ---------------------------------------------------------------------------
alter table public.buyer_access
  alter column buyer_org_id drop not null,
  add column buyer_email text check (buyer_email = lower(btrim(buyer_email)) and buyer_email like '%_@_%'),
  add constraint buyer_access_one_buyer check (num_nonnulls(buyer_org_id, buyer_email) = 1);
create unique index buyer_access_active_email on public.buyer_access (order_id, buyer_email) where revoked_at is null and buyer_email is not null;
create index buyer_access_by_email on public.buyer_access (buyer_email) where revoked_at is null;

-- The one rule for "shared with me": my confirmed email, or my organisation.
create or replace function public.my_buyer_access()
returns table (id uuid, order_id uuid, granted_at timestamptz, share_fields text[])
language sql stable security definer set search_path = ''
as $$
  select distinct on (a.order_id) a.id, a.order_id, a.granted_at, a.share_fields
    from public.buyer_access a
   where a.revoked_at is null and public.account_open()
     and (a.buyer_email = public.my_confirmed_email()
          or a.buyer_org_id in (select m.buyer_org_id from public.buyer_org_members m where m.user_id = auth.uid()))
   order by a.order_id, a.buyer_email nulls last;   -- what was chosen for this person comes before their organisation's
$$;
revoke execute on function public.my_buyer_access from public, anon;
grant execute on function public.my_buyer_access to authenticated;

create or replace function public.is_buyer_of(oid uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.my_buyer_access() a where a.order_id = oid);
$$;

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
    join public.my_buyer_access() a on a.order_id = p.order_id
   where p.order_id = p_order and p.status = 'published'
   limit 1;
$$;

-- A buyer reads shares through my_buyer_access(); only the factory reads the list itself
-- (it holds other people's email addresses).
drop policy "roles read buyer access" on public.buyer_access;
create policy "roles read buyer access" on public.buyer_access for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor']));

-- With open sign-up, the names of all buyers are not for everyone.
drop policy "signed-in users read buyer orgs" on public.buyer_orgs;
grant select on public.buyer_orgs to authenticated;
create policy "own organisation or the factory's buyers" on public.buyer_orgs for select to authenticated
  using (exists (select 1 from public.buyer_org_members m where m.buyer_org_id = id and m.user_id = auth.uid())
         or exists (select 1 from public.orders o where o.buyer_org_id = buyer_orgs.id and public.is_member(o.factory_id))
         or exists (select 1 from public.buyer_access a where a.buyer_org_id = buyer_orgs.id and public.is_member(a.factory_id)));
