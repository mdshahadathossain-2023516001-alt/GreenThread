-- Auth phase 1: an invite is claimed only by a confirmed email address.
--
-- Before: the invite was claimed as soon as an account existed, so an account made
-- with somebody else's address got the role before anyone proved they own it.
-- Now it is claimed when auth.users.email_confirmed_at is set: at creation (when
-- confirmation is off, or by a verified provider) or later, by the emailed link.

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
   where i.email = lower(new.email) and i.accepted_at is null
  on conflict (user_id, factory_id) do nothing;
  update public.factory_invites set accepted_at = now()
   where email = lower(new.email) and accepted_at is null;
  return new;
end;
$$;

revoke execute on function public.claim_invites from public, anon, authenticated;

create trigger on_auth_user_confirmed_claim_invites
  after update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function public.claim_invites();

-- Same inputs and reply as before. An existing account is added at once only when
-- its email is confirmed; otherwise the invite waits for the confirmation.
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
    set role = excluded.role, valid_until = excluded.valid_until, accepted_at = null;
  return jsonb_build_object('status', 'invited', 'email', em, 'role', p_role);
end;
$$;
