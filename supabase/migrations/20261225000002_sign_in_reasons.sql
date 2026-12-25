-- Say why a sign-in or a password reset was refused.
--
-- The auth plan gave one answer for a wrong password and for an email without an
-- account. The product owner chose clear reasons instead (25 December 2026). The
-- sign-up page already tells whether an email has an account. Every answer here is
-- counted first: 10 for one email and 50 in all from one network in 15 minutes, so
-- these functions cannot be used to try long lists of addresses.

-- After Supabase refused a password: records it as login_failed does, then the reason.
create function public.login_refused(p_email text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  has_password boolean;
begin
  if not public.login_failed(p_email) then
    return 'rate_limited';
  end if;
  select coalesce(u.encrypted_password, '') <> '' into has_password
    from auth.users u where lower(u.email) = lower(btrim(p_email)) limit 1;
  return case when has_password is null then 'no_account' when has_password then 'wrong_password' else 'no_password' end;
end;
$$;

-- Before a reset email is asked for: why none can be sent, or null. Counted apart from
-- wrong passwords, so asking for a link never uses up someone's sign-in attempts.
create function public.reset_refused(p_email text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_key text := 'reset:' || lower(btrim(p_email));
begin
  if p_email is null or length(p_email) > 320 or not public.login_allowed(v_key) then
    return 'rate_limited';
  end if;
  insert into public.login_attempts (email_hash, ip_prefix) values (sha256(convert_to(v_key, 'UTF8')), public.request_ip_prefix());
  if not exists (select 1 from auth.users u where lower(u.email) = lower(btrim(p_email))) then
    return 'no_account';
  end if;
  return null;
end;
$$;

revoke execute on function public.login_refused, public.reset_refused from public, anon, authenticated;
grant execute on function public.login_refused, public.reset_refused to anon, authenticated;
