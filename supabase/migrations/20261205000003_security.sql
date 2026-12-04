-- Helpers, grants, row-level security, audit log and immutability guards.

-- ---------------------------------------------------------------------------
-- Helper functions (security definer so policies don't recurse through RLS)
-- ---------------------------------------------------------------------------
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
      and (roles is null or m.role::text = any (roles))
  );
$$;

create or replace function public.current_buyer_org()
returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.buyer_org_id from public.buyer_org_members m
  where m.user_id = auth.uid()
  order by m.created_at
  limit 1;
$$;

create or replace function public.is_buyer_of(oid uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.buyer_access b
    join public.buyer_org_members m on m.buyer_org_id = b.buyer_org_id
    where b.order_id = oid and b.revoked_at is null and m.user_id = auth.uid()
  );
$$;

-- Actor for audit rows: the signed-in user, or an actor passed by a service routine.
create or replace function public.current_actor()
returns uuid
language sql stable set search_path = ''
as $$
  select coalesce(auth.uid(), nullif(current_setting('app.actor_id', true), '')::uuid);
$$;

-- ---------------------------------------------------------------------------
-- Grants: anon sees only public reference data; authenticated goes through RLS.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on all tables in schema public from authenticated;

grant select on public.emission_factors, public.material_factors, public.benchmarks, public.signing_keys to anon, authenticated;

grant select on
  public.factories, public.factory_members, public.factory_invites, public.lines, public.meters,
  public.readings, public.bills, public.production_logs, public.emissions_hourly,
  public.ml_models, public.forecasts, public.anomalies, public.recommendations,
  public.buyer_orgs, public.buyer_org_members, public.orders, public.order_allocations,
  public.passports, public.buyer_access, public.ingestion_runs, public.alerts, public.audit_log
to authenticated;

grant update (name, country, city, mib_id, timezone, settings) on public.factories to authenticated;
grant insert, update, delete on public.factory_members, public.factory_invites, public.lines, public.meters to authenticated;
grant insert, update, delete on public.production_logs, public.orders, public.order_allocations to authenticated;
grant insert, update on public.bills to authenticated;
grant update (status, status_reason, status_changed_by, status_changed_at, updated_at) on public.recommendations to authenticated;
grant insert, update on public.buyer_access to authenticated;
grant update (resolved_at) on public.alerts to authenticated;
grant delete on public.passports to authenticated;
-- Note: no insert/update on passports for clients. Drafts come from allocate_order(),
-- publishing from the sign_passport Edge Function (service role) via publish_passport().

-- service_role bypasses RLS in Supabase; make its table privileges explicit.
grant all on all tables in schema public to service_role;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table public.factories          enable row level security;
alter table public.factory_members    enable row level security;
alter table public.factory_invites    enable row level security;
alter table public.lines              enable row level security;
alter table public.meters             enable row level security;
alter table public.gateway_tokens     enable row level security;
alter table public.readings           enable row level security;
alter table public.bills              enable row level security;
alter table public.production_logs    enable row level security;
alter table public.emission_factors   enable row level security;
alter table public.material_factors   enable row level security;
alter table public.benchmarks         enable row level security;
alter table public.emissions_hourly   enable row level security;
alter table public.ml_models          enable row level security;
alter table public.forecasts          enable row level security;
alter table public.anomalies          enable row level security;
alter table public.recommendations    enable row level security;
alter table public.buyer_orgs         enable row level security;
alter table public.buyer_org_members  enable row level security;
alter table public.orders             enable row level security;
alter table public.order_allocations  enable row level security;
alter table public.passports          enable row level security;
alter table public.buyer_access       enable row level security;
alter table public.signing_keys       enable row level security;
alter table public.ingestion_runs     enable row level security;
alter table public.alerts             enable row level security;
alter table public.audit_log          enable row level security;
alter table public.rate_limits        enable row level security;
alter table public.app_settings       enable row level security;

-- factories
create policy "members read factory" on public.factories for select to authenticated
  using (public.is_member(id));
create policy "admins update factory" on public.factories for update to authenticated
  using (public.is_member(id, array['factory_admin'])) with check (public.is_member(id, array['factory_admin']));

-- factory_members / invites
create policy "members read members" on public.factory_members for select to authenticated
  using (public.is_member(factory_id) or user_id = auth.uid());
create policy "admins insert members" on public.factory_members for insert to authenticated
  with check (public.is_member(factory_id, array['factory_admin']));
create policy "admins update members" on public.factory_members for update to authenticated
  using (public.is_member(factory_id, array['factory_admin'])) with check (public.is_member(factory_id, array['factory_admin']));
create policy "admins delete members" on public.factory_members for delete to authenticated
  using (public.is_member(factory_id, array['factory_admin']));

create policy "admins manage invites" on public.factory_invites for all to authenticated
  using (public.is_member(factory_id, array['factory_admin'])) with check (public.is_member(factory_id, array['factory_admin']));

-- lines / meters
create policy "members read lines" on public.lines for select to authenticated using (public.is_member(factory_id));
create policy "admins write lines" on public.lines for all to authenticated
  using (public.is_member(factory_id, array['factory_admin'])) with check (public.is_member(factory_id, array['factory_admin']));
create policy "members read meters" on public.meters for select to authenticated using (public.is_member(factory_id));
create policy "admins write meters" on public.meters for all to authenticated
  using (public.is_member(factory_id, array['factory_admin'])) with check (public.is_member(factory_id, array['factory_admin']));
-- gateway_tokens: no policies (service role only)

-- readings
create policy "members read readings" on public.readings for select to authenticated
  using (exists (select 1 from public.meters m
                 where m.id = readings.meter_id
                   and public.is_member(m.factory_id, array['factory_admin', 'energy_manager', 'auditor'])));

-- bills
create policy "energy roles read bills" on public.bills for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager', 'auditor']));
create policy "energy managers add bills" on public.bills for insert to authenticated
  with check (public.is_member(factory_id, array['factory_admin', 'energy_manager']) and status = 'pending_review');
create policy "energy managers review bills" on public.bills for update to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager']))
  with check (public.is_member(factory_id, array['factory_admin', 'energy_manager']));

-- production logs
create policy "roles read production" on public.production_logs for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager', 'merchandiser', 'auditor']));
create policy "energy managers write production" on public.production_logs for all to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager']))
  with check (public.is_member(factory_id, array['factory_admin', 'energy_manager']));

-- reference data
create policy "anyone reads factors" on public.emission_factors for select to anon, authenticated using (true);
create policy "anyone reads materials" on public.material_factors for select to anon, authenticated using (true);
create policy "anyone reads benchmarks" on public.benchmarks for select to anon, authenticated using (true);
create policy "anyone reads signing keys" on public.signing_keys for select to anon, authenticated using (true);

-- emissions / ML outputs
create policy "roles read emissions" on public.emissions_hourly for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager', 'merchandiser', 'auditor']));
create policy "roles read models" on public.ml_models for select to authenticated
  using (factory_id is null or public.is_member(factory_id, array['factory_admin', 'energy_manager', 'auditor']));
create policy "roles read forecasts" on public.forecasts for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager', 'auditor']));
create policy "roles read anomalies" on public.anomalies for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager', 'auditor']));
create policy "roles read recommendations" on public.recommendations for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager', 'auditor']));
create policy "energy managers set recommendation status" on public.recommendations for update to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager']))
  with check (public.is_member(factory_id, array['factory_admin', 'energy_manager']));

-- buyers
create policy "signed-in users read buyer orgs" on public.buyer_orgs for select to authenticated using (true);
create policy "users read own buyer memberships" on public.buyer_org_members for select to authenticated
  using (user_id = auth.uid());

-- orders / allocations
create policy "roles read orders" on public.orders for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor']) or public.is_buyer_of(id));
create policy "merchandisers write orders" on public.orders for all to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser']))
  with check (public.is_member(factory_id, array['factory_admin', 'merchandiser']));
create policy "roles read allocations" on public.order_allocations for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor']));
create policy "merchandisers write allocations" on public.order_allocations for all to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser']))
  with check (public.is_member(factory_id, array['factory_admin', 'merchandiser']));

-- passports
create policy "roles read passports" on public.passports for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor']));
create policy "buyers read shared passports" on public.passports for select to authenticated
  using (status in ('published', 'superseded') and public.is_buyer_of(order_id));
create policy "merchandisers delete drafts" on public.passports for delete to authenticated
  using (status = 'draft' and public.is_member(factory_id, array['factory_admin', 'merchandiser']));

-- buyer access
create policy "roles read buyer access" on public.buyer_access for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor'])
         or exists (select 1 from public.buyer_org_members m
                    where m.buyer_org_id = buyer_access.buyer_org_id and m.user_id = auth.uid()));
create policy "admins grant access" on public.buyer_access for insert to authenticated
  with check (public.is_member(factory_id, array['factory_admin']));
create policy "admins revoke access" on public.buyer_access for update to authenticated
  using (public.is_member(factory_id, array['factory_admin'])) with check (public.is_member(factory_id, array['factory_admin']));

-- operations
create policy "energy roles read ingestion runs" on public.ingestion_runs for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager']));
create policy "energy roles read alerts" on public.alerts for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager']));
create policy "energy roles resolve alerts" on public.alerts for update to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'energy_manager']))
  with check (public.is_member(factory_id, array['factory_admin', 'energy_manager']));
create policy "admins and auditors read audit log" on public.audit_log for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'auditor']));
-- rate_limits, app_settings, gateway_tokens: no policies.

-- ---------------------------------------------------------------------------
-- Audit log: one trigger for every business table
-- ---------------------------------------------------------------------------
create or replace function public.audit_row()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  old_j jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  new_j jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  row_j jsonb := coalesce(new_j, old_j);
  d jsonb;
  fid uuid;
begin
  if tg_op = 'UPDATE' then
    select coalesce(jsonb_object_agg(n.key, jsonb_build_array(old_j -> n.key, n.value)), '{}'::jsonb)
      into d
      from jsonb_each(new_j) n
     where (old_j -> n.key) is distinct from n.value and n.key <> 'updated_at';
    if d = '{}'::jsonb then
      return null;
    end if;
  else
    d := row_j;
  end if;

  fid := case when tg_table_name = 'factories' then (row_j ->> 'id')::uuid
              else (row_j ->> 'factory_id')::uuid end;

  insert into public.audit_log (factory_id, actor_id, action, entity, entity_id, diff)
  values (fid, public.current_actor(), lower(tg_op), tg_table_name,
          coalesce(row_j ->> 'id', row_j ->> 'user_id'), d);
  return null;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['factories', 'factory_members', 'factory_invites', 'lines', 'meters', 'bills',
                           'production_logs', 'recommendations', 'orders', 'order_allocations',
                           'passports', 'buyer_access', 'gateway_tokens', 'alerts']
  loop
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I
                    for each row execute function public.audit_row()', t);
  end loop;
end $$;

create or replace function public.forbid_change()
returns trigger
language plpgsql
as $$
begin
  raise exception '% on % is not allowed: %', lower(tg_op), tg_table_name, tg_argv[0]
    using errcode = 'insufficient_privilege';
end;
$$;

create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function public.forbid_change('the audit log is append-only');
create trigger emission_factors_versioned before update or delete on public.emission_factors
  for each row execute function public.forbid_change('emission factors are versioned; insert a new row with a later valid_from');

-- ---------------------------------------------------------------------------
-- Passport immutability: published rows only ever move to superseded.
-- ---------------------------------------------------------------------------
create or replace function public.guard_passport()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'published passports cannot be deleted' using errcode = 'insufficient_privilege';
    end if;
    return old;
  end if;

  if old.status = 'superseded' then
    raise exception 'superseded passports are read-only' using errcode = 'insufficient_privilege';
  end if;

  if old.status = 'published' then
    if new.status <> 'superseded'
       or new.payload is distinct from old.payload
       or new.sha256 is distinct from old.sha256
       or new.signature is distinct from old.signature
       or new.key_id is distinct from old.key_id
       or new.public_slug is distinct from old.public_slug
       or new.published_at is distinct from old.published_at
       or new.version is distinct from old.version
       or new.order_id is distinct from old.order_id then
      raise exception 'published passports are read-only; publish a new version instead'
        using errcode = 'insufficient_privilege';
    end if;
    new.superseded_at := coalesce(new.superseded_at, now());
    return new;
  end if;

  -- draft
  if new.status = 'published' and coalesce(current_setting('app.publishing', true), '') <> 'on' then
    raise exception 'passports are published only through publish_passport()' using errcode = 'insufficient_privilege';
  end if;
  if new.status = 'superseded' then
    raise exception 'a draft cannot be superseded' using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger passports_guard before update or delete on public.passports
  for each row execute function public.guard_passport();

-- Keep at least one admin per factory.
create or replace function public.guard_last_admin()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.role = 'factory_admin'
     and (tg_op = 'DELETE' or new.role <> 'factory_admin' or new.valid_until is not null)
     and exists (select 1 from public.factories f where f.id = old.factory_id)
     and not exists (select 1 from public.factory_members m
                     where m.factory_id = old.factory_id and m.role = 'factory_admin'
                       and m.user_id <> old.user_id and m.valid_until is null) then
    raise exception 'a factory must keep at least one factory_admin' using errcode = 'check_violation';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger factory_members_last_admin before update or delete on public.factory_members
  for each row execute function public.guard_last_admin();

-- ---------------------------------------------------------------------------
-- RPCs callable by signed-in users
-- ---------------------------------------------------------------------------
create or replace function public.create_factory(p_name text, p_country text default 'BD', p_city text default null,
                                                 p_mib_id text default null, p_timezone text default 'Asia/Dhaka')
returns public.factories
language plpgsql security definer set search_path = ''
as $$
declare f public.factories;
begin
  if auth.uid() is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;
  insert into public.factories (name, country, city, mib_id, timezone)
  values (p_name, upper(p_country), p_city, p_mib_id, p_timezone)
  returning * into f;
  insert into public.factory_members (user_id, factory_id, role, invited_by)
  values (auth.uid(), f.id, 'factory_admin', auth.uid());
  return f;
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

  select u.id into uid from auth.users u where lower(u.email) = em;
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

-- Claim pending invites when an invited person signs up.
create or replace function public.claim_invites()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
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

create trigger on_auth_user_created_claim_invites after insert on auth.users
  for each row execute function public.claim_invites();

create or replace function public.create_buyer_org(p_name text, p_country text default null)
returns public.buyer_orgs
language plpgsql security definer set search_path = ''
as $$
declare b public.buyer_orgs;
begin
  if auth.uid() is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;
  insert into public.buyer_orgs (name, country, created_by) values (p_name, p_country, auth.uid()) returning * into b;
  insert into public.buyer_org_members (user_id, buyer_org_id) values (auth.uid(), b.id);
  return b;
end;
$$;

-- Fixed-window rate limiter keyed by the caller; returns true when the call is allowed.
create or replace function public.hit_rate_limit(p_bucket text, p_limit integer default 60, p_window_seconds integer default 60)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  ws timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  k text := coalesce(auth.uid()::text, 'anon') || ':' || p_bucket;
  c integer;
begin
  insert into public.rate_limits as r (key, window_start, count) values (k, ws, 1)
  on conflict (key, window_start) do update set count = r.count + 1
  returning r.count into c;
  return c <= p_limit;
end;
$$;

revoke execute on function public.create_factory, public.invite_member, public.create_buyer_org,
  public.hit_rate_limit from public, anon;
grant execute on function public.create_factory, public.invite_member, public.create_buyer_org,
  public.hit_rate_limit to authenticated;
revoke execute on function public.audit_row, public.claim_invites, public.guard_last_admin from public, anon, authenticated;
