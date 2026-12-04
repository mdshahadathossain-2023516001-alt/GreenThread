-- RPCs used by the Next.js API routes.

-- Register a meter and its gateway token in one step. The route generates the
-- token, shows it once, and passes only its SHA-256 here.
create or replace function public.register_meter(
  p_factory uuid, p_name text, p_energy_source public.energy_source, p_unit text, p_token_hash text,
  p_line uuid default null, p_device_id text default null, p_max_per_minute double precision default 1000)
returns public.meters
language plpgsql security definer set search_path = ''
as $$
declare m public.meters;
begin
  if not public.is_member(p_factory, array['factory_admin']) then
    raise exception 'only a factory_admin can register meters' using errcode = 'insufficient_privilege';
  end if;
  if p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'token hash must be a hex SHA-256' using errcode = 'check_violation';
  end if;
  insert into public.meters (factory_id, line_id, name, energy_source, unit, device_id, max_per_minute)
  values (p_factory, p_line, p_name, p_energy_source, p_unit, p_device_id, p_max_per_minute)
  returning * into m;
  insert into public.gateway_tokens (meter_id, factory_id, token_hash) values (m.id, p_factory, p_token_hash);
  return m;
end;
$$;

-- Revoke a meter's tokens (and optionally issue a new one).
create or replace function public.rotate_gateway_token(p_meter uuid, p_token_hash text default null)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  fid uuid;
  n integer;
begin
  select factory_id into fid from public.meters where id = p_meter;
  if fid is null or not public.is_member(fid, array['factory_admin']) then
    raise exception 'only a factory_admin can rotate gateway tokens' using errcode = 'insufficient_privilege';
  end if;
  update public.gateway_tokens set revoked_at = now() where meter_id = p_meter and revoked_at is null;
  get diagnostics n = row_count;
  if p_token_hash is not null then
    insert into public.gateway_tokens (meter_id, factory_id, token_hash) values (p_meter, fid, p_token_hash);
  end if;
  return n;
end;
$$;

-- Dashboard aggregation over emissions_hourly. SECURITY INVOKER: row-level
-- security on emissions_hourly decides what the caller sees.
-- p_group: any of 'line', 'source', 'day', 'hour', 'month' (others are ignored).
create or replace function public.emissions_summary(p_factory uuid, p_from timestamptz, p_to timestamptz,
                                                    p_group text[] default array['day'])
returns table (
  bucket_start timestamptz, line_id uuid, line_name text, energy_source public.energy_source, unit text,
  energy double precision, kg_co2e double precision,
  metered_share double precision, filled_share double precision, estimated_share double precision
)
language sql stable security invoker set search_path = ''
as $$
  select
    case when 'hour' = any (p_group) then e.hour
         when 'day' = any (p_group) then (date_trunc('day', e.hour at time zone f.timezone)) at time zone f.timezone
         when 'month' = any (p_group) then (date_trunc('month', e.hour at time zone f.timezone)) at time zone f.timezone
    end as bucket_start,
    case when 'line' = any (p_group) then e.line_id end as line_id,
    case when 'line' = any (p_group) then coalesce(l.name, 'Shared / whole factory') end as line_name,
    case when 'source' = any (p_group) then e.energy_source end as energy_source,
    case when 'source' = any (p_group) then e.unit end as unit,
    case when 'source' = any (p_group) then sum(e.energy) end as energy,
    sum(e.kg_co2e) as kg_co2e,
    sum(e.energy_raw) / nullif(sum(e.energy), 0),
    sum(e.energy_filled) / nullif(sum(e.energy), 0),
    sum(e.energy_estimated) / nullif(sum(e.energy), 0)
  from public.emissions_hourly e
  join public.factories f on f.id = e.factory_id
  left join public.lines l on l.id = e.line_id
  where e.factory_id = p_factory and e.hour >= p_from and e.hour < p_to
  group by 1, 2, 3, 4, 5
  order by 1 nulls first, 3 nulls first, 4 nulls first;
$$;

revoke execute on function public.register_meter, public.rotate_gateway_token, public.emissions_summary from public, anon;
grant execute on function public.register_meter, public.rotate_gateway_token, public.emissions_summary to authenticated, service_role;
grant execute on function public.is_member, public.current_buyer_org to authenticated;
