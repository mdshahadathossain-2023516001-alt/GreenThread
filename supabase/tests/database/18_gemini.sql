-- Gemini provider: model prices in a table, batches record their provider, and a
-- knowledge-base search compares only vectors from the query's own model.
\set ON_ERROR_STOP on
\echo '18_gemini: model prices, batch provider, search within one embedding model'

do $$
begin
  assert (select count(*) from public.ai_model_prices where provider = 'gemini') >= 6, 'Gemini prices are seeded';
  assert (select input_per_mtok from public.ai_model_prices where model = 'gemini-3.5-flash-lite') = 0.30, 'flash-lite input';
  assert (select batch_output_per_mtok from public.ai_model_prices where model = 'gemini-4-hydrogen') = 3.75, 'hydrogen batch output';
  assert not exists (select 1 from public.ai_model_prices where source_url is null or checked_on is null), 'every price has a source';
end $$;

-- a batch records its provider (default anthropic for rows written before Gemini)
insert into public.ai_batches (provider_batch_id, task, request_count, provider, model)
  values ('batches/test-1', 'bill_extraction', 2, 'gemini', 'gemini-3.5-flash-lite');
do $$
declare ok boolean := false;
begin
  begin
    insert into public.ai_batches (provider_batch_id, task, request_count, provider) values ('x', 'bill_extraction', 1, 'other');
  exception when check_violation then ok := true; end;
  assert ok, 'unknown batch provider is refused';
end $$;

-- the same 1,536-dimension column holds OpenAI and Gemini vectors; a search sees only its own model's chunks
create temp table g as
  select (select array_agg(case when i = 1 then 1.0 else 0 end) from generate_series(1, 1536) i)::extensions.vector as x;
grant select on g to authenticated;
insert into public.kb_documents (id, factory_id, title, doc_type, status) values
  ('d3000000-0000-4000-8000-000000000001', null, 'Mixed models', 'standard', 'ready');
insert into public.kb_chunks (document_id, factory_id, chunk_index, content, embedding, embedding_model)
  select 'd3000000-0000-4000-8000-000000000001'::uuid, null::uuid, 0, 'OpenAI vector', x, 'openai/text-embedding-3-small' from g union all
  select 'd3000000-0000-4000-8000-000000000001'::uuid, null::uuid, 1, 'Gemini vector', x, 'gemini/gemini-embedding-2' from g;

select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$
begin
  assert (select array_agg(content) from public.match_chunks((select x from g), 'f0000000-0000-4000-8000-000000000001', 4,
                                                              null, 'gemini/gemini-embedding-2')
           where content in ('OpenAI vector', 'Gemini vector')) = array['Gemini vector'], 'gemini query sees only gemini chunks';
  assert (select array_agg(content) from public.match_chunks((select x from g), 'f0000000-0000-4000-8000-000000000001', 4,
                                                              null, 'openai/text-embedding-3-small')
           where content in ('OpenAI vector', 'Gemini vector')) = array['OpenAI vector'], 'openai query sees only openai chunks';
  assert (select count(*) from public.ai_model_prices) >= 6, 'signed-in users read prices';
end $$;
reset role;

do $$
declare ok boolean := false;
begin
  begin
    insert into public.kb_chunks (document_id, chunk_index, content, embedding, embedding_model)
      select 'd3000000-0000-4000-8000-000000000001', 5, 'x', x, 'text-embedding-3-small' from g;
  exception when check_violation then ok := true; end;
  assert ok, 'embedding_model must name the provider';
end $$;
\echo '18_gemini: ok'
