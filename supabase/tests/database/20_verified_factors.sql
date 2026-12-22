-- Verified IPCC values, assumed densities, and "estimated" factors on passports.
\set ON_ERROR_STOP on
\echo '20_verified_factors: verified per-TJ values, assumed densities, estimated factors'

do $$
declare
  gas public.emission_factors;
  dsl public.emission_factors;
  ok boolean;
begin
  -- 1. per-TJ factors: verified, with the cited source
  assert (select verified and not estimated and kg_co2e_per_unit = 56100
                 and source_name like 'IPCC 2006 GL via EU 2018/2066 Annex VI%'
                 and source_url = 'https://www.legislation.gov.uk/eur/2018/2066/annex/VI'
            from public.emission_factors where id = 'e0000000-0000-4000-8000-000000000008'), 'natural gas 56,100 kg/TJ verified';
  assert (select verified and kg_co2e_per_unit = 74100
            from public.emission_factors where id = 'e0000000-0000-4000-8000-000000000009'), 'diesel 74,100 kg/TJ verified';
  assert (select count(*) from public.fuel_properties where property = 'ncv' and status = 'verified' and verified
            and source_url = 'https://www.legislation.gov.uk/eur/2018/2066/annex/VI'
            and ((fuel = 'natural_gas' and value = 48.0) or (fuel = 'diesel' and value = 43.0))) = 2, 'NCVs verified';

  -- 2. densities: assumptions with a note, never verified, no TODO left
  assert (select count(*) from public.fuel_properties where property = 'density' and status = 'assumption' and not verified
            and todo is null and note like 'Assumption%'
            and ((fuel = 'natural_gas' and value = 0.68 and unit = 'kg/m3') or (fuel = 'diesel' and value = 0.84 and unit = 'kg/L'))) = 2,
         'densities are assumptions';
  ok := false;
  begin
    update public.fuel_properties set verified = true where fuel = 'diesel' and property = 'density';
  exception when check_violation then ok := true; end;
  assert ok, 'an assumption cannot be marked verified without changing its status';

  -- 4. derived per-unit factors: estimated (not verified), and the ones in use
  gas := public.factor_for('BD', 'natural_gas', 'm3', current_date);
  dsl := public.factor_for('BD', 'diesel', 'L', current_date);
  assert gas.estimated and not gas.verified, 'gas factor is estimated';
  assert abs(gas.kg_co2e_per_unit - 56100 * 48.0 / 1e6 * 0.68) < 1e-6, 'gas: 56,100 x 48.0 / 1e6 x 0.68 = 1.831104 kg/m3';
  assert dsl.estimated and abs(dsl.kg_co2e_per_unit - 74100 * 43.0 / 1e6 * 0.84) < 1e-6, 'diesel: 2.676492 kg/L';
  assert gas.notes like '%density 0.68 kg/m3 is an assumption%', 'the note names the assumption';

  -- provenance: a measured figure that uses an estimated factor is estimated, never measured
  assert public.pv(10, 1, 0, 0, 0, 'ref', array[gas.id]) ->> 'source_type' = 'estimated', 'estimated factor -> estimated';
  assert (public.pv(10, 1, 0, 0, 0, 'ref', array[gas.id]) ->> 'confidence')::numeric <= 0.60, 'confidence capped';
  assert public.pv(10, 1, 0, 0, 0, 'ref', array[gas.id]) ->> 'factor_status' = 'estimated', 'factor_status shown';
  assert public.pv(10, 1, 0, 0, 0, 'ref', array['e0000000-0000-4000-8000-000000000001'::uuid]) ->> 'source_type' = 'measured',
         'a verified factor keeps measured';
  assert public.pv(10, 0, 0, 0, 1, 'ref', array[gas.id]) ->> 'source_type' = 'simulated', 'simulated stays the weakest';

  ok := false;
  begin
    insert into public.emission_factors (country, energy_source, kg_co2e_per_unit, unit, year, valid_from, source_name, verified, estimated)
    values ('BD', 'lpg', 1, 'L', 2026, '2030-01-01', 'test', true, true);
  exception when check_violation then ok := true; end;
  assert ok, 'a factor cannot be both verified and estimated';

  assert exists (select 1 from public.plausibility_rules where rule = 'estimated_factor' and severity = 'blocking'), 'rule exists';
end $$;
\echo '20_verified_factors: ok'
