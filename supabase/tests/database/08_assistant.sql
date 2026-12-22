-- Knowledge base and assistant threads: shared vs factory documents, private threads.
\set ON_ERROR_STOP on
\echo '08_assistant: kb chunks, match_chunks, threads'

create temp table v as
  select (select array_agg(case when i = 1 then 1.0 else 0 end) from generate_series(1, 1536) i)::extensions.vector as x,
         (select array_agg(case when i = 2 then 1.0 else 0 end) from generate_series(1, 1536) i)::extensions.vector as y;
grant select on v to authenticated;

insert into public.kb_documents (id, factory_id, title, doc_type, status) values
  ('d1000000-0000-4000-8000-000000000001', null, 'GHG Protocol', 'standard', 'ready'),
  ('d1000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', 'Buyer code A', 'buyer_code', 'ready'),
  ('d1000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000002', 'Buyer code B', 'buyer_code', 'ready');
insert into public.kb_chunks (document_id, factory_id, chunk_index, content, embedding, embedding_model)
  select 'd1000000-0000-4000-8000-000000000001'::uuid, null::uuid, 0, 'Scope 3 covers value chain emissions', x, 'openai/text-embedding-3-small' from v union all
  select 'd1000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', 0, 'Buyer A wants scope 3 data', x, 'openai/text-embedding-3-small' from v union all
  select 'd1000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000002', 0, 'Buyer B secret rule', x, 'openai/text-embedding-3-small' from v;
insert into public.assistant_threads (id, factory_id, user_id, title) values
  ('a1000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'Energy question');
insert into public.assistant_messages (thread_id, factory_id, role, content) values
  ('a1000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'user', 'Why did kWh per piece rise?');

-- allowed: factory A's energy manager sees shared + A's chunks and their own thread
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.kb_chunks) = 2, 'shared and own factory chunks';
  assert (select count(*) from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000001', 10)) = 2, 'search sees 2';
  assert (select count(*) from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000002', 10)) = 1,
    'asking with factory B id still returns only the shared chunk';
  assert (select max(similarity) from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000001', 10)) > 0.99, 'cosine';
  assert (select count(*) from public.assistant_threads) = 1 and (select count(*) from public.assistant_messages) = 1, 'own thread';
end $$;
reset role;

-- blocked: another member of factory A cannot read the thread
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.assistant_threads) = 0, 'threads are private to their author';
  assert (select count(*) from public.assistant_messages) = 0, 'and so are their messages';
end $$;
reset role;

-- blocked: factory B's admin sees only shared and B's chunks, none of A's
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  assert (select count(*) from public.kb_chunks where factory_id = 'f0000000-0000-4000-8000-000000000001') = 0, 'no A chunks';
  assert (select count(*) from public.match_chunks((select x from v), 'f0000000-0000-4000-8000-000000000001', 10)) = 1,
    'asking with factory A id returns only the shared chunk';
  assert (select count(*) from public.kb_documents) = 2, 'shared + own documents';
  begin
    insert into public.kb_chunks (document_id, factory_id, chunk_index, content, embedding, embedding_model)
      select 'd1000000-0000-4000-8000-000000000003'::uuid, 'f0000000-0000-4000-8000-000000000002'::uuid, 1, 'x', y,
             'openai/text-embedding-3-small' from v;
  exception when insufficient_privilege then ok := true; end;
  assert ok, 'only the core service writes chunks';
end $$;
reset role;
\echo '08_assistant: ok'
