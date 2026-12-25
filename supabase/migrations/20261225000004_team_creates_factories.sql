-- The GreenThread team creates factories and picks their admins inside the app.
--
-- Until now both were possible only in Supabase. A platform admin (active, session past the
-- two-step code) may now do it through the four functions below. Nobody else can, and nobody
-- becomes a platform_admin or buyer_admin through the app. The database-only functions
-- (admin_create_factory, grant_factory_admin, revoke_factory_admin) stay closed to the app.

-- ---------------------------------------------------------------------------
-- 1. The guard: factory admin rows also change for a platform admin
-- ---------------------------------------------------------------------------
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
     -- the GreenThread team, through the team_ functions (nobody has direct write access)
     and not (tg_table_name = 'factory_members' and public.is_platform_admin())
     -- deleting a person's account removes their rows (the last-admin guard still applies)
     and not (tg_op = 'DELETE' and coalesce(auth.role(), '') = '') then
    raise exception 'Admin roles are managed by the GreenThread team.'
      using errcode = 'insufficient_privilege', hint = 'admin_role_locked';
  end if;
  return coalesce(new, old);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Who may be made a factory admin
-- ---------------------------------------------------------------------------
create or replace function public.check_new_factory_admin(p_email text)
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare u uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform admin can manage factories' using errcode = 'insufficient_privilege';
  end if;
  select x.id into u from auth.users x where lower(x.email) = lower(btrim(p_email)) and x.email_confirmed_at is not null;
  if u is null then
    raise exception 'No account with a confirmed email for this address. The person signs up first.'
      using errcode = 'check_violation', hint = 'no_confirmed_account';
  end if;
  if u = auth.uid() then
    raise exception 'You cannot make yourself a factory admin.' using errcode = 'insufficient_privilege', hint = 'own_admin';
  end if;
  if exists (select 1 from public.profiles p where p.user_id = u and p.status <> 'active') then
    raise exception 'This account is restricted or blocked.' using errcode = 'check_violation', hint = 'account_not_active';
  end if;
  return u;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. What the Factories screen calls
-- ---------------------------------------------------------------------------
create or replace function public.team_list_factories()
returns table (id uuid, name text, city text, country text, created_at timestamptz, members bigint, admins jsonb)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform admin can manage factories' using errcode = 'insufficient_privilege';
  end if;
  return query
  select f.id, f.name, f.city, f.country, f.created_at,
         (select count(*) from public.factory_members m where m.factory_id = f.id and (m.valid_until is null or m.valid_until > now())),
         coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'email', u.email, 'name', nullif(p.full_name, '')) order by u.email)
                     from public.factory_members m
                     join auth.users u on u.id = m.user_id
                     left join public.profiles p on p.user_id = m.user_id
                    where m.factory_id = f.id and (m.role = 'factory_admin' or 'factory_admin' = any (m.extra_roles))
                      and (m.valid_until is null or m.valid_until > now())), '[]'::jsonb)
    from public.factories f
   order by lower(f.name), f.id;
end;
$$;

create or replace function public.team_create_factory(p_name text, p_city text, p_admin_email text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare f public.factories;
begin
  perform public.check_new_factory_admin(p_admin_email);
  -- Bangladesh only: the emission factors and tariffs we hold are Bangladesh's
  f := public.admin_create_factory(btrim(p_name), 'BD', nullif(btrim(p_city), ''), null, 'Asia/Dhaka', p_admin_email);
  return f.id;
end;
$$;

create or replace function public.team_add_factory_admin(p_factory uuid, p_email text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare u uuid := public.check_new_factory_admin(p_email);
begin
  perform 1 from public.factories f where f.id = p_factory for update;
  if not found then
    raise exception 'factory not found' using errcode = 'no_data_found';
  end if;
  if exists (select 1 from public.factory_members m where m.factory_id = p_factory and m.user_id = u
                and m.role = 'factory_admin' and m.valid_until is null) then
    raise exception 'This person is already an admin of this factory.' using errcode = 'check_violation', hint = 'already_admin';
  end if;
  perform public.grant_factory_admin(p_factory, p_email);
end;
$$;

-- Takes the person's access to the factory away, as revoke_factory_admin does.
create or replace function public.team_remove_factory_admin(p_factory uuid, p_user uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform admin can manage factories' using errcode = 'insufficient_privilege';
  end if;
  -- one change at a time, so two removals cannot leave a factory without an admin
  perform 1 from public.factories f where f.id = p_factory for update;
  if not found or not exists (select 1 from public.factory_members m where m.factory_id = p_factory and m.user_id = p_user
                                 and (m.role = 'factory_admin' or 'factory_admin' = any (m.extra_roles))) then
    raise exception 'this person is not an admin of this factory' using errcode = 'no_data_found';
  end if;
  if not exists (select 1 from public.factory_members m where m.factory_id = p_factory and m.user_id <> p_user
                    and m.role = 'factory_admin' and m.valid_until is null) then
    raise exception 'A factory must keep at least one admin. Add another admin first.'
      using errcode = 'check_violation', hint = 'last_admin';
  end if;
  delete from public.factory_members m where m.factory_id = p_factory and m.user_id = p_user;
end;
$$;

revoke execute on function public.check_new_factory_admin, public.team_list_factories, public.team_create_factory,
  public.team_add_factory_admin, public.team_remove_factory_admin from public, anon, authenticated;
grant execute on function public.team_list_factories, public.team_create_factory, public.team_add_factory_admin,
  public.team_remove_factory_admin to authenticated;
