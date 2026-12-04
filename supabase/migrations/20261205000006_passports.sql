-- Passport publishing and public verification.
-- Signing happens in the sign_passport Edge Function (private key in a Supabase
-- secret). It calls publish_passport() with the service role to store the
-- frozen payload, hash and signature in one transaction.

create or replace function public.publish_passport(
  p_passport uuid, p_payload jsonb, p_sha256 text, p_signature text, p_key_id text,
  p_slug text, p_published_at timestamptz, p_actor uuid, p_reason text default null)
returns public.passports
language plpgsql security definer set search_path = ''
as $$
declare
  d public.passports;
  prev public.passports;
  p public.passports;
begin
  select * into d from public.passports where id = p_passport for update;
  if not found then
    raise exception 'passport % not found', p_passport using errcode = 'no_data_found';
  end if;
  if d.status <> 'draft' then
    raise exception 'passport % is %, only drafts can be published', p_passport, d.status using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.factory_members m
                  where m.user_id = p_actor and m.factory_id = d.factory_id and m.role = 'factory_admin'
                    and (m.valid_until is null or m.valid_until > now())) then
    raise exception 'only a factory_admin can publish passports' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.signing_keys k where k.key_id = p_key_id and k.retired_at is null) then
    raise exception 'unknown or retired signing key %', p_key_id using errcode = 'check_violation';
  end if;
  -- the signed document must be the reviewed draft plus publication metadata
  if (p_payload - 'passport') is distinct from d.payload then
    raise exception 'signed payload does not match the reviewed draft' using errcode = 'check_violation';
  end if;

  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.publishing', 'on', true);

  select * into prev from public.passports where order_id = d.order_id and status = 'published' for update;
  if found then
    update public.passports
       set status = 'superseded', superseded_by = d.id,
           superseded_reason = coalesce(nullif(trim(p_reason), ''), format('replaced by version %s', d.version))
     where id = prev.id;
  end if;

  update public.passports
     set status = 'published', payload = p_payload, sha256 = p_sha256, signature = p_signature,
         key_id = p_key_id, public_slug = p_slug, published_at = p_published_at, published_by = p_actor
   where id = d.id
  returning * into p;

  perform set_config('app.publishing', 'off', true);
  return p;
end;
$$;

revoke execute on function public.publish_passport from public, anon, authenticated;
grant execute on function public.publish_passport to service_role;

-- Public, read-only view of one passport by slug (used by /p/{slug}).
create or replace function public.get_public_passport(p_slug text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'public_slug', p.public_slug,
    'status', p.status,
    'version', p.version,
    'published_at', p.published_at,
    'superseded_at', p.superseded_at,
    'superseded_reason', p.superseded_reason,
    'latest_slug', (select l.public_slug from public.passports l
                     where l.order_id = p.order_id and l.status = 'published' and l.id <> p.id),
    'sha256', p.sha256,
    'signature', p.signature,
    'key_id', p.key_id,
    'public_key', (select k.public_key from public.signing_keys k where k.key_id = p.key_id),
    'payload', p.payload)
  from public.passports p
  where p.public_slug = p_slug and p.status in ('published', 'superseded');
$$;

revoke execute on function public.get_public_passport from public;
grant execute on function public.get_public_passport to anon, authenticated, service_role;
