-- Plan 3 phase I: AI usage log, budgets, spend by local month, bill result cache
-- columns, passport texts and the public text function.
\set ON_ERROR_STOP on
\echo '14_ai_costs: ai_usage, budgets, passport texts'

insert into public.ai_usage (factory_id, task, model, input_tokens, output_tokens, cost_usd, outcome, created_at) values
  ('f0000000-0000-4000-8000-000000000001', 'bill_extraction', 'claude-haiku-5-5', 1000, 200, 0.0002, 'ok', '2026-03-15 06:00+00'),
  ('f0000000-0000-4000-8000-000000000001', 'passport_writer', 'claude-sonnet-5-5', 3000, 800, 0.014, 'ok', '2026-03-31 19:00+00'),  -- 1 April in Dhaka
  ('f0000000-0000-4000-8000-000000000002', 'standards_qa', 'claude-sonnet-5-5', 3000, 800, 5.0, 'ok', '2026-03-20 06:00+00');
insert into public.ai_budgets (factory_id, monthly_limit_usd) values ('f0000000-0000-4000-8000-000000000001', 10);

do $$ begin
  assert public.ai_spend('f0000000-0000-4000-8000-000000000001', '2026-03-20 06:00+00') = 0.0002,
    'March spend in Dhaka time leaves out the call made on 1 April local time';
  assert public.ai_spend('f0000000-0000-4000-8000-000000000001', '2026-04-10 06:00+00') = 0.014, 'April spend';
  assert public.ai_spend('f0000000-0000-4000-8000-000000000002', '2026-03-20 06:00+00') = 5.0, 'factory B';
end $$;

-- allowed: factory A's admin reads A's usage and budget
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  assert (select count(*) from public.ai_usage) = 2, 'admin A sees only A''s usage';
  assert (select monthly_limit_usd from public.ai_budgets) = 10, 'reads the budget';
  begin
    update public.ai_budgets set monthly_limit_usd = 1000;
    get diagnostics ok = row_count;
    ok := not ok;
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'a factory admin cannot raise its own budget';
  ok := false;
  begin
    insert into public.ai_usage (factory_id, task, model, outcome) values ('f0000000-0000-4000-8000-000000000001', 'topic', 'x', 'ok');
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'users cannot write usage rows';
end $$;
reset role;

-- blocked: the merchandiser (not admin or compliance) sees no usage; factory B's admin sees only B's
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
do $$ begin assert (select count(*) from public.ai_usage) = 0, 'merchandiser sees no usage'; end $$;
reset role;
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.ai_usage) = 1, 'B sees one row';
  assert (select count(*) from public.ai_budgets) = 0, 'B cannot see A''s budget';
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

-- bills: hash format and extraction status
do $$ declare ok boolean := false; begin
  begin
    insert into public.bills (factory_id, file_hash) values ('f0000000-0000-4000-8000-000000000001', 'not-a-hash');
  exception when check_violation then ok := true; end;
  assert ok, 'file_hash must be a SHA-256 hex digest';
  ok := false;
  begin
    insert into public.bills (factory_id, extraction_status) values ('f0000000-0000-4000-8000-000000000001', 'later');
  exception when check_violation then ok := true; end;
  assert ok, 'unknown extraction status';
end $$;

-- passport texts: shown publicly only when verified, published and still about the published payload
insert into public.orders (id, factory_id, buyer_org_id, po_number, product, pieces, start_date, end_date) values
  ('00000000-0000-4000-8000-0000000000e1', 'f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   'PO-TEXT', 'Tee', 100, '2025-04-10', '2025-04-10');
insert into public.passports (id, order_id, factory_id, version, payload)
  values ('00000000-0000-4000-8000-0000000000e2', '00000000-0000-4000-8000-0000000000e1', 'f0000000-0000-4000-8000-000000000001', 1,
          '{"schema":"greenthread.passport/2","emissions":{"total_kg_co2e":{"value":12.5}}}');
select pg_temp.approve('00000000-0000-4000-8000-0000000000e2');
select set_config('app.publishing', 'on', true);
update public.passports set status = 'published', sha256 = repeat('a', 64), signature = 's', key_id = 'k', public_slug = 'text-slug',
       published_at = now() where id = '00000000-0000-4000-8000-0000000000e2';
select set_config('app.publishing', 'off', true);

insert into public.passport_texts (passport_id, factory_id, payload_digest, status, summary_en, summary_bn, points, attempts, model)
select id, factory_id, public.payload_digest(payload), 'rejected', null, null, '[]', 3, 'claude-sonnet-5-5'
  from public.passports where id = '00000000-0000-4000-8000-0000000000e2';
do $$ begin
  assert (select count(*) from public.get_public_passport_text('text-slug')) = 0, 'rejected text is never shown';
end $$;
insert into public.passport_texts (passport_id, factory_id, payload_digest, status, summary_en, summary_bn, points, attempts, model)
select id, factory_id, repeat('0', 64), 'verified', 'Old text', 'পুরনো', '[]', 1, 'claude-sonnet-5-5'
  from public.passports where id = '00000000-0000-4000-8000-0000000000e2';
do $$ begin
  assert (select count(*) from public.get_public_passport_text('text-slug')) = 0, 'a text about another payload is not shown';
end $$;
insert into public.passport_texts (passport_id, factory_id, payload_digest, status, summary_en, summary_bn, points, attempts, model)
select id, factory_id, public.payload_digest(payload), 'verified', 'This order emitted 12.5 kg CO2e.', 'এই অর্ডারে ১২.৫ কেজি।',
       '[{"text":"12.5 kg CO2e","source_ref":"emissions.total_kg_co2e"}]', 1, 'claude-sonnet-5-5'
  from public.passports where id = '00000000-0000-4000-8000-0000000000e2';

set local role anon;
do $$ begin
  assert (select summary_en from public.get_public_passport_text('text-slug')) = 'This order emitted 12.5 kg CO2e.', 'anon reads it';
  assert (select count(*) from public.get_public_passport_text('no-such-slug')) = 0, 'unknown slug';
end $$;
reset role;

-- members of factory B cannot read A's texts
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ begin assert (select count(*) from public.passport_texts) = 0, 'B sees none of A''s texts'; end $$;
reset role;
select set_config('request.jwt.claims', '', true);
\echo '14_ai_costs: ok'
