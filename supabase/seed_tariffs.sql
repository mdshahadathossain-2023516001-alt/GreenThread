-- BERC retail electricity tariffs (industrial classes) and the demo factories' class.
--
-- Source: BERC retail electricity tariff notification no. 28.01.0000.012.04.003.26.2521,
-- dated 3 June 2026 (BERC order 2026/22), effective from the June 2026 bill month.
-- Rates in BDT per kWh; demand charge in BDT per kW per month.
-- Peak 17:00-23:00, off-peak 23:00-17:00.
--
-- Rates confirmed: checked against the PDF by the team, 2026-12-12 (BERC notification
-- no. 28.01.0000.012.04.003.26.2521, 3 June 2026; the 4-page Bangla PDF signed by the
-- BERC secretary). Every rate, demand charge and load range below matches its tables
-- for LT-C1 (এলটি—সি ১), MT-3 (এমটি—৩), HT-3 (এইচটি—৩), EHT-1 and EHT-2.
-- The demand basis is footnote 2 of the notification: sanctioned load for all LT and
-- MT customers; for HT and EHT, the higher of the recorded maximum demand and 80% of the
-- sanctioned load. Peak and off-peak hours are footnotes 6 and 4. Existing demand
-- charges are unchanged (item 2). Prepaid customers get a 0.5% rebate on the net bill
-- excluding VAT (item 4). That is a bill fee, so it is outside the energy and demand
-- check.

insert into public.tariff_templates (name, customer_class, class_code, voltage_level, min_load_kw, max_load_kw,
                                     peak_start, peak_end, flat_rate, offpeak_rate, peak_rate, demand_charge, demand_basis,
                                     effective_from, source_url, source_reference, entered_by) values
  ('BERC LT-C1 industrial (230/400 V, 0-80 kW)', 'LT-C1', 'LT-C1', '230/400 V', 0, 80,
   '17:00', '23:00', 12.73, 11.45, 15.27, 48.00, 'sanctioned_load', '2026-06-01', null,
   'BERC retail electricity tariff notification no. 28.01.0000.012.04.003.26.2521, dated 3 June 2026 (BERC order 2026/22), effective from the June 2026 bill month',
   'GreenThread team'),
  ('BERC MT-3 industrial (11 kV, above 50 kW to 5 MW)', 'MT-3', 'MT-3', '11 kV', 50, 5000,
   '17:00', '23:00', 12.85, 11.56, 16.06, 90.00, 'sanctioned_load', '2026-06-01', null,
   'BERC retail electricity tariff notification no. 28.01.0000.012.04.003.26.2521, dated 3 June 2026 (BERC order 2026/22), effective from the June 2026 bill month',
   'GreenThread team'),
  ('BERC HT-3 industrial (33 kV, above 5 MW to 30 MW)', 'HT-3', 'HT-3', '33 kV', 5000, 30000,
   '17:00', '23:00', 12.75, 11.47, 15.93, 90.00, 'max_of_recorded_and_80pct_sanctioned', '2026-06-01', null,
   'BERC retail electricity tariff notification no. 28.01.0000.012.04.003.26.2521, dated 3 June 2026 (BERC order 2026/22), effective from the June 2026 bill month',
   'GreenThread team'),
  ('BERC EHT-1 industrial (132/230 kV, 20 MW to 140 MW)', 'EHT-1', 'EHT-1', '132/230 kV', 20000, 140000,
   '17:00', '23:00', 12.66, 11.39, 15.82, 90.00, 'max_of_recorded_and_80pct_sanctioned', '2026-06-01', null,
   'BERC retail electricity tariff notification no. 28.01.0000.012.04.003.26.2521, dated 3 June 2026 (BERC order 2026/22), effective from the June 2026 bill month',
   'GreenThread team'),
  ('BERC EHT-2 industrial (132/230 kV, above 140 MW)', 'EHT-2', 'EHT-2', '132/230 kV', 140000, null,
   '17:00', '23:00', 12.61, 11.35, 15.76, 90.00, 'max_of_recorded_and_80pct_sanctioned', '2026-06-01', null,
   'BERC retail electricity tariff notification no. 28.01.0000.012.04.003.26.2521, dated 3 June 2026 (BERC order 2026/22), effective from the June 2026 bill month',
   'GreenThread team')
on conflict (customer_class, effective_from) do nothing;

-- Demo factories: MT-3 (11 kV). Sanctioned loads sit above each factory's simulated
-- 15-minute peak: the two simulated factories peak at about 1,060-1,075 kW over 90
-- days, the seed demo factory at about 275 kW. scripts/simulate_factory.py sets the
-- same values when it creates the simulated factories.
update public.factories set tariff_class = 'MT-3', rate_mode = 'tou', sanctioned_load_kw = 1200
 where id in ('f0000000-0000-4000-8000-0000000000c1', 'f0000000-0000-4000-8000-0000000000c2');
update public.factories set tariff_class = 'MT-3', rate_mode = 'tou', sanctioned_load_kw = 300
 where id = 'f0000000-0000-4000-8000-000000000001';
