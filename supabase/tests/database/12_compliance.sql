-- Plan 3 phase G: provenance on every figure, compliance-officer approval,
-- plausibility flags, share_fields.
\set ON_ERROR_STOP on
\echo '12_compliance: provenance, approval flow, plausibility, share_fields'

-- the auditor also holds compliance_officer (a second role)
update public.factory_members set extra_roles = array['compliance_officer']::public.member_role[]
 where user_id = 'c0000000-0000-4000-8000-000000000004';

-- Two months of factory data: March 2025 at 2.0 kWh/piece, April 2025 at 1.2 kWh/piece (a 40% drop).
-- April's Sewing 1 energy is 75% metered and 25% gap-filled.
insert into public.emissions_hourly (factory_id, line_id, hour, energy_source, basis, unit, energy, energy_raw,
                                     energy_filled, kg_co2e, factor_id) values
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2025-03-10 04:00+00', 'grid_electricity',
   'meter', 'kWh', 2000, 2000, 0, 1240, 'e0000000-0000-4000-8000-000000000001'),
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2025-04-10 04:00+00', 'grid_electricity',
   'meter', 'kWh', 1200, 900, 300, 744, 'e0000000-0000-4000-8000-000000000001');
insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours) values
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2025-03-10', 'A', 1000, 8),
  ('f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2025-04-10', 'A', 1000, 8);
insert into public.orders (id, factory_id, buyer_org_id, po_number, product, pieces, start_date, end_date) values
  ('00000000-0000-4000-8000-0000000000d1', 'f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   'PO-PLAUS', 'Polo shirt', 500, '2025-04-10', '2025-04-10');
select public.set_order_allocations('00000000-0000-4000-8000-0000000000d1',
  '[{"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2025-04-10T04:00:00Z","period_end":"2025-04-10T05:00:00Z","machine_hours":4}]');

-- every carbon and energy figure carries its provenance; a total takes its weakest source
do $$ declare p jsonb; f jsonb; n int := 0; begin
  select payload into p from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1' and status = 'draft';
  assert p ->> 'schema' = 'greenthread.passport/2', 'payload v2';
  for f in
    select v from jsonb_each(p -> 'emissions') e(k, v) where k <> 'shared_output_share'
    union all select x -> 'energy' from jsonb_array_elements(p -> 'energy_by_source') x
    union all select x -> 'kg_co2e' from jsonb_array_elements(p -> 'energy_by_source') x
    union all select x -> 'energy' from jsonb_array_elements(p -> 'breakdown') x
    union all select x -> 'kg_co2e' from jsonb_array_elements(p -> 'breakdown') x
  loop
    n := n + 1;
    assert jsonb_typeof(f) = 'object' and f ? 'value' and f ? 'source_type' and f ? 'confidence' and f ? 'source_ref',
      format('figure without provenance: %s', f);
  end loop;
  assert n >= 8, format('checked %s figures', n);
  -- 25% gap-filled in the parts makes the total "estimated", never "measured"
  assert p #>> '{emissions,kg_co2e_total,source_type}' = 'estimated', 'weakest source wins';
  assert (p #>> '{emissions,kg_co2e_total,confidence}')::numeric = round((0.75 * 0.97 + 0.25 * 0.60)::numeric, 2), 'weighted confidence';
  assert p #>> '{emissions,kg_co2e_total,factor_id}' = 'e0000000-0000-4000-8000-000000000001', 'factor id on the figure';
  assert (p #>> '{data_quality,shares,estimated}')::numeric = 0.25, 'shares by source type';
end $$;

-- ---------- approval flow ----------
-- the energy manager cannot submit; the merchandiser can
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  begin
    perform public.submit_passport_for_review((select id from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1'));
  exception when others then ok := true; end;
  assert ok, 'energy manager cannot submit (cannot even see the passport)';
end $$;
reset role;

select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
select public.submit_passport_for_review(id) from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1';
do $$ declare ok boolean := false; begin
  assert (select status::text from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1') = 'in_review', 'in review';
  -- the plausibility checks ran: 40% drop, 25% estimated, unverified factor? (grid factor is verified)
  assert exists (select 1 from public.passport_flags where rule = 'mom_drop'), 'a 40% drop in kWh per piece raises a flag';
  assert exists (select 1 from public.passport_flags where rule = 'data_gaps'), 'more than 20% estimated raises a flag';
  assert exists (select 1 from public.passport_flags where rule = 'benchmark_missing' and severity = 'info'), 'benchmark not loaded: info only';
  assert not exists (select 1 from public.passport_flags where rule = 'unverified_factor'), 'the grid factor is verified';
  begin
    perform public.review_passport((select id from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1'), 'approve');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'a merchandiser cannot approve';
  ok := false;
  begin
    update public.passports set status = 'approved' where order_id = '00000000-0000-4000-8000-0000000000d1';
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'status cannot be set directly';
end $$;
reset role;

-- factory admin without the compliance role cannot approve either
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  begin
    perform public.review_passport((select id from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1'), 'approve');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'a factory admin is not a compliance officer';
end $$;
reset role;

-- the compliance officer (auditor + extra role) must clear blocking flags, then approves
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; pid uuid; cleared jsonb; p public.passports; begin
  select id into pid from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1';
  begin
    perform public.review_passport(pid, 'approve', 'looks fine');
  exception when check_violation then ok := true; end;
  assert ok, 'blocking flags must be cleared before approval';
  ok := false;
  begin
    perform public.review_passport(pid, 'approve', null, jsonb_build_array(jsonb_build_object(
      'flag_id', (select id from public.passport_flags where passport_id = pid and rule = 'mom_drop'), 'note', '')));
  exception when check_violation then ok := true; end;
  assert ok, 'clearing a flag needs a note';
  select jsonb_agg(jsonb_build_object('flag_id', id, 'note', 'Checked: new LED lighting and VFDs installed in April'))
    into cleared from public.passport_flags where passport_id = pid and severity = 'blocking' and cleared_at is null;
  p := public.review_passport(pid, 'approve', 'Approved after checking the April retrofit', cleared);
  assert p.status::text = 'approved' and p.approved_by = 'c0000000-0000-4000-8000-000000000004', 'approved by the officer';
  assert p.approval_comment = 'Approved after checking the April retrofit', 'comment stored';
end $$;
reset role;

do $$ begin
  assert exists (select 1 from public.audit_log where entity = 'passports' and action = 'update'
                  and actor_id = 'c0000000-0000-4000-8000-000000000004' and diff ? 'approved_by'), 'approval in the audit log';
  assert (select count(*) from public.passport_flags f join public.passports p on p.id = f.passport_id
           where p.order_id = '00000000-0000-4000-8000-0000000000d1' and f.severity = 'blocking' and f.cleared_by is null) = 0, 'all cleared';
end $$;

-- signing: approved passes; anything else is refused
select set_config('request.jwt.claims', '', true);   -- back to the service role
select public.publish_passport(p.id, p.payload || '{"passport":{"version":1}}', repeat('d', 64), 'sig', 'test-key-1', 'plaus-1',
                               now(), 'c0000000-0000-4000-8000-000000000001')
  from public.passports p where p.order_id = '00000000-0000-4000-8000-0000000000d1' and p.status = 'approved';

-- a new allocation of a passport under review sends it back to draft; rejection needs a reason
select set_config('request.jwt.claims', '', true);   -- back to the service role
select public.set_order_allocations('00000000-0000-4000-8000-0000000000d1',
  '[{"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2025-04-10T04:00:00Z","period_end":"2025-04-10T05:00:00Z","machine_hours":5}]');
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
select public.submit_passport_for_review(id) from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1' and status = 'draft';
reset role;
select set_config('request.jwt.claims', '', true);
do $$ declare ok boolean := false; pid uuid; begin
  select id into pid from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1' and status = 'in_review';
  begin
    perform public.publish_passport(pid, (select payload from public.passports where id = pid), repeat('e', 64), 's', 'test-key-1',
                                    'plaus-2', now(), 'c0000000-0000-4000-8000-000000000001');
  exception when check_violation then ok := true; end;
  assert ok, 'a passport in review cannot be signed';
  perform public.set_order_allocations('00000000-0000-4000-8000-0000000000d1',
    '[{"line_id":"10000000-0000-4000-8000-000000000002","period_start":"2025-04-10T04:00:00Z","period_end":"2025-04-10T05:00:00Z","machine_hours":4}]');
  assert (select status::text from public.passports where id = pid) = 'draft', 'changed allocations send it back to draft';
end $$;
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
select public.submit_passport_for_review(id) from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1' and status = 'draft';
reset role;
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; pid uuid; p public.passports; begin
  select id into pid from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1' and status = 'in_review';
  begin
    perform public.review_passport(pid, 'reject', '  ');
  exception when check_violation then ok := true; end;
  assert ok, 'rejection needs a reason';
  p := public.review_passport(pid, 'reject', 'Machine hours do not match the line log');
  assert p.status::text = 'rejected' and p.rejection_reason = 'Machine hours do not match the line log', 'rejected with reason';
end $$;
reset role;

-- an explaining recommendation (done in the window) suppresses the month-on-month flag
select set_config('request.jwt.claims', '', true);   -- back to the service role
update public.recommendations set status = 'done' where id = 'd0000000-0000-4000-8000-000000000001';
update public.recommendations set status_changed_at = '2025-04-05 00:00+00' where id = 'd0000000-0000-4000-8000-000000000001';
select public.allocate_order('00000000-0000-4000-8000-0000000000d1');
do $$ begin
  assert not exists (select 1 from public.check_plausibility(
    (select id from public.passports where order_id = '00000000-0000-4000-8000-0000000000d1' and status = 'draft')) f
    where f.rule = 'mom_drop'), 'explained drop is not flagged';
end $$;

-- ---------- share_fields: buyers see only what the factory ticks ----------
select set_config('request.jwt.claims', '', true);   -- back to the service role
insert into public.buyer_access (buyer_org_id, order_id, factory_id, granted_by, share_fields)
  values ('b0000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d1', 'f0000000-0000-4000-8000-000000000001',
          'c0000000-0000-4000-8000-000000000001', array['emissions']);
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000007","role":"authenticated"}', true);
set local role authenticated;
do $$ declare b jsonb; begin
  b := public.buyer_passport('00000000-0000-4000-8000-0000000000d1');
  assert b ->> 'status' = 'published' and b ->> 'public_slug' = 'plaus-1', 'buyer gets the published version';
  assert b -> 'payload' ? 'emissions' and b -> 'payload' ? 'order', 'shared fields and the order';
  assert not (b -> 'payload' ? 'breakdown') and not (b -> 'payload' ? 'energy_by_source') and not (b -> 'payload' ? 'allocations'),
    'unticked fields are not shown to the buyer';
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
do $$ declare ok boolean := false; begin
  begin
    update public.buyer_access set share_fields = array['salaries'] where order_id = '00000000-0000-4000-8000-0000000000d1';
  exception when check_violation then ok := true; end;
  assert ok, 'only known fields can be shared';
end $$;
\echo '12_compliance: ok'
