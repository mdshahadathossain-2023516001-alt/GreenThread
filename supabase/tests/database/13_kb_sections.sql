-- Knowledge base by section: topic filter, at most 4 passages, two embedding sizes, RLS.
\set ON_ERROR_STOP on
\echo '13_kb_sections: topics, top 4, BGE column, RLS'

create temp table v as
  select (select array_agg(case when i = 1 then 1.0 else 0 end) from generate_series(1, 1536) i)::extensions.vector as x,
         (select array_agg(case when i = 1 then 1.0 else 0 end) from generate_series(1, 1024) i)::extensions.vector as b;
grant select on v to authenticated;

insert into public.kb_documents (id, factory_id, title, doc_type, status, year, topics) values
  ('d2000000-0000-4000-8000-000000000001', null, 'GHG Protocol Scope 2 Guidance', 'standard', 'ready', 2015, array['scope2']),
  ('d2000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000002', 'Buyer code B', 'buyer_code', 'ready', 2026, array['scope3']);
insert into public.kb_chunks (document_id, factory_id, chunk_index, content, embedding, embedding_model, section_title, section_path, source, year, topic)
  select 'd2000000-0000-4000-8000-000000000001'::uuid, null::uuid, g, 'Scope 2 passage ' || g, x, 'openai/text-embedding-3-small', '6.1 Market-based method',
         'Scope 2 Guidance > 6 > 6.1', 'GHG Protocol', 2015, array['scope2'] from v, generate_series(0, 5) g;
insert into public.kb_chunks (document_id, factory_id, chunk_index, content, embedding, embedding_model, source, year, topic)
  select 'd2000000-0000-4000-8000-000000000001'::uuid, null::uuid, 10, 'Tariff passage', x, 'openai/text-embedding-3-small', 'BERC', 2024, array['tariff'] from v;
insert into public.kb_chunks (document_id, factory_id, chunk_index, content, embedding_bge, embedding_model, source, year, topic)
  select 'd2000000-0000-4000-8000-000000000001'::uuid, null::uuid, 20, 'Bangla passage (BGE-M3)', b, 'bge/bge-m3', 'GHG Protocol', 2015,
         array['scope2'] from v;
insert into public.kb_chunks (document_id, factory_id, chunk_index, content, embedding, embedding_model, topic)
  select 'd2000000-0000-4000-8000-000000000002'::uuid, 'f0000000-0000-4000-8000-000000000002'::uuid, 0, 'B secret', x, 'openai/text-embedding-3-small', array['scope3'] from v;

-- allowed: factory A's energy manager
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare r record; ok boolean := false; begin
  assert (select count(*) from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000001', 10)) = 4,
    'never more than 4 passages, even when asked for 10';
  assert (select count(*) from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000001', 4, array['tariff'])) = 1,
    'topic filter';
  assert (select bool_and('scope2' = any (topic)) from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000001', 4,
          array['scope2'])), 'only scope2 passages';
  select * into r from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000001', 1, array['scope2']);
  assert r.section_path = 'Scope 2 Guidance > 6 > 6.1' and r.source = 'GHG Protocol' and r.year = 2015, 'section, source and year come back';
  select * into r from public.match_chunks((select b from v), 'f0000000-0000-4000-8000-000000000001', 4);
  assert r.content = 'Bangla passage (BGE-M3)' and r.similarity > 0.99, 'a 1,024-dimension query searches the BGE-M3 column';
  assert (select count(*) from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000001', 4, array['scope3'])) = 0,
    'factory B''s passages stay hidden, even by topic';
  begin
    insert into public.kb_chunks (document_id, chunk_index, content, embedding, embedding_model) select 'd2000000-0000-4000-8000-000000000001', 99, 'x', x, 'openai/text-embedding-3-small' from v;
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'users cannot write chunks';
end $$;
reset role;

-- blocked: factory B's admin sees its own passage but none of A's (there are none) and the shared ones
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000002', 4, array['scope3'])) = 1,
    'B sees its own buyer code';
end $$;
reset role;

do $$ declare ok boolean := false; begin
  begin
    insert into public.kb_chunks (document_id, chunk_index, content, embedding_model) values ('d2000000-0000-4000-8000-000000000001', 98, 'no vector', 'openai/text-embedding-3-small');
  exception when check_violation then ok := true; end;
  assert ok, 'a chunk needs at least one embedding';
end $$;
\echo '13_kb_sections: ok'
