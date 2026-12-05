-- Add-on phase D: the order footprint chart (horizontal bar by line and source)
-- reads the passport payload. Drafts now carry "breakdown": kg CO2e and energy
-- per bucket (production line or shared loads) and energy source, computed by
-- the same order_emission_parts() that allocate_order uses. Signing is
-- unchanged: the breakdown is part of the reviewed draft that gets signed.
-- Passports published before this migration have no breakdown; the chart then
-- falls back to energy_by_source and the lines/shared totals.

create or replace function public.add_passport_breakdown()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status <> 'draft' then
    return new;
  end if;
  new.payload := new.payload || jsonb_build_object('breakdown', coalesce((
    select jsonb_agg(jsonb_build_object(
             'bucket', b.bucket, 'line_id', b.line_id, 'line_name', coalesce(l.name, 'Shared loads'),
             'energy_source', b.energy_source, 'unit', b.unit,
             'energy', round(b.energy::numeric, 4), 'kg_co2e', round(b.kg::numeric, 4))
           order by b.kg desc, b.bucket, l.name, b.energy_source::text)
      from (select bucket, line_id, energy_source, unit, sum(energy) as energy, sum(kg_co2e) as kg
              from public.order_emission_parts(new.order_id) group by 1, 2, 3, 4) b
      left join public.lines l on l.id = b.line_id), '[]'::jsonb));
  return new;
end;
$$;
revoke execute on function public.add_passport_breakdown from public, anon, authenticated;

create trigger passports_breakdown before insert or update of payload on public.passports
  for each row execute function public.add_passport_breakdown();
