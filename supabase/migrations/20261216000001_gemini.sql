-- Gemini as an AI provider (LLM_PROVIDER=gemini, EMBEDDINGS_PROVIDER=gemini), next to
-- Claude and OpenAI.
--   * ai_model_prices: USD prices per million tokens, read by app/ai/models.py when it
--     logs a call to ai_usage. Gemini prices live here, not in the code; change a
--     price with an UPDATE when Google changes it.
--   * ai_batches: which provider and model ran the batch (the monthly bill job can
--     use the Anthropic Message Batches API or the Gemini Batch API)
--   * kb_chunks.embedding_model: now "provider/model" (e.g. "gemini/gemini-embedding-2",
--     "openai/text-embedding-3-small"). OpenAI and Gemini both write 1,536-dimension
--     vectors to kb_chunks.embedding, so a search must compare only vectors from
--     the same model: match_chunks takes the query's model and skips the others.

-- ---------------------------------------------------------------------------
-- Model prices
-- ---------------------------------------------------------------------------
create table public.ai_model_prices (
  model                        text primary key,
  provider                     text not null check (provider in ('gemini', 'anthropic', 'openai')),
  kind                         text not null default 'generate' check (kind in ('generate', 'embed')),
  input_per_mtok               numeric(10, 4) not null check (input_per_mtok >= 0),
  output_per_mtok              numeric(10, 4) not null default 0 check (output_per_mtok >= 0),
  cache_read_per_mtok          numeric(10, 4) not null default 0 check (cache_read_per_mtok >= 0),
  -- null: a cache write costs the same as normal input (no surcharge)
  cache_write_per_mtok         numeric(10, 4) check (cache_write_per_mtok >= 0),
  -- explicit-cache storage, USD per million tokens per hour (0: implicit caching only)
  cache_storage_per_mtok_hour  numeric(10, 4) not null default 0 check (cache_storage_per_mtok_hour >= 0),
  -- Batch prices; null: half the standard price
  batch_input_per_mtok         numeric(10, 4) check (batch_input_per_mtok >= 0),
  batch_output_per_mtok        numeric(10, 4) check (batch_output_per_mtok >= 0),
  batch_cache_read_per_mtok    numeric(10, 4) check (batch_cache_read_per_mtok >= 0),
  source_url                   text not null,
  checked_on                   date not null,
  notes                        text,
  updated_at                   timestamptz not null default now()
);
create trigger ai_model_prices_touch before update on public.ai_model_prices
  for each row execute function public.touch_updated_at();
alter table public.ai_model_prices enable row level security;
grant select on public.ai_model_prices to authenticated;
grant all on public.ai_model_prices to service_role;
create policy "signed-in users read model prices" on public.ai_model_prices for select to authenticated using (true);

-- Paid tier, Standard and Batch, from https://ai.google.dev/gemini-api/docs/pricing
-- (served from aistudio.google.com/docs/pricing), checked 2026-12-16. Output prices
-- include thinking tokens. Gemini 4 models support implicit caching only (no storage
-- fee); Google announces a 1.25x input charge on Gemini 4 cache writes from
-- 2027-01-12 (set cache_write_per_mtok then). The free tier costs nothing but Google
-- may use its content to improve its products.
insert into public.ai_model_prices
  (model, provider, kind, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,
   cache_storage_per_mtok_hour, batch_input_per_mtok, batch_output_per_mtok, batch_cache_read_per_mtok,
   source_url, checked_on, notes)
values
  ('gemini-3.5-flash-lite', 'gemini', 'generate', 0.30, 2.50, 0.03, null, 1.00, 0.15, 1.25, 0.015,
   'https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite', '2026-12-16',
   'Input price is for text/image/video/audio; PDF tokens bill at the image rate. Storage applies to explicit caches only.'),
  ('gemini-4-hydrogen', 'gemini', 'generate', 1.50, 7.50, 0.075, null, 0, 0.75, 3.75, 0.0375,
   'https://ai.google.dev/gemini-api/docs/pricing#gemini-4-hydrogen', '2026-12-16',
   'Implicit caching only (explicit caching is not supported).'),
  ('gemini-4-neon', 'gemini', 'generate', 3.00, 15.00, 0.15, null, 0, 1.50, 7.50, 0.075,
   'https://ai.google.dev/gemini-api/docs/pricing#gemini-4-neon', '2026-12-16',
   'Paid tier only. Implicit caching only (explicit caching is not supported).'),
  ('gemini-4-carbon', 'gemini', 'generate', 4.00, 20.00, 0.20, null, 0, 2.00, 10.00, 0.10,
   'https://ai.google.dev/gemini-api/docs/pricing#gemini-4-carbon', '2026-12-16',
   'Paid tier only. Implicit caching only (explicit caching is not supported).'),
  ('gemini-embedding-2', 'gemini', 'embed', 0.20, 0, 0, null, 0, 0.10, null, null,
   'https://ai.google.dev/gemini-api/docs/pricing#gemini-embedding-2', '2026-12-16', 'Text input price.'),
  ('gemini-embedding-001', 'gemini', 'embed', 0.15, 0, 0, null, 0, 0.075, null, null,
   'https://ai.google.dev/gemini-api/docs/pricing#gemini-embedding', '2026-12-16', 'Text-only embedding model.');

-- ---------------------------------------------------------------------------
-- Batches: provider and model
-- ---------------------------------------------------------------------------
alter table public.ai_batches add column provider text not null default 'anthropic'
  check (provider in ('anthropic', 'gemini'));
alter table public.ai_batches add column model text;

-- ---------------------------------------------------------------------------
-- Knowledge base: provider-qualified embedding model, search within one model
-- ---------------------------------------------------------------------------
update public.kb_chunks set embedding_model = 'openai/text-embedding-3-small' where embedding_model = 'text-embedding-3-small';
update public.kb_chunks set embedding_model = 'bge/bge-m3' where embedding_model in ('bge-m3', 'BAAI/bge-m3');
alter table public.kb_chunks alter column embedding_model drop default;
alter table public.kb_chunks add constraint kb_chunks_embedding_model_qualified check (embedding_model like '%_/_%');
create index kb_chunks_embedding_model_idx on public.kb_chunks (embedding_model);

-- Top passages by cosine similarity, as the calling user (RLS applies), optionally
-- within topics. The query vector's size picks the column (1,536 = embedding,
-- 1,024 = embedding_bge); p_model limits the search to chunks embedded with the same
-- model as the query (vectors from different models are not comparable). Never more
-- than 4 passages.
drop function if exists public.match_chunks(extensions.vector, uuid, integer, text[]);
create function public.match_chunks(query_embedding extensions.vector, p_factory_id uuid, k integer default 4,
                                    p_topics text[] default null, p_model text default null)
returns table (id bigint, document_id uuid, chunk_index integer, content text, metadata jsonb, title text,
               source_url text, doc_type text, factory_id uuid, similarity double precision,
               section_title text, section_path text, source text, year integer, topic text[])
language plpgsql stable security invoker set search_path = public, extensions
as $$
begin
  if vector_dims(query_embedding) = 1024 then
    return query
    select c.id, c.document_id, c.chunk_index, c.content, c.metadata, d.title, d.source_url, d.doc_type, c.factory_id,
           1 - (c.embedding_bge <=> query_embedding), c.section_title, c.section_path, c.source, c.year, c.topic
      from public.kb_chunks c join public.kb_documents d on d.id = c.document_id
     where (c.factory_id is null or c.factory_id = p_factory_id) and d.status = 'ready' and c.embedding_bge is not null
       and (p_model is null or c.embedding_model = p_model)
       and (p_topics is null or cardinality(p_topics) = 0 or c.topic && p_topics)
     order by c.embedding_bge <=> query_embedding
     limit least(greatest(k, 1), 4);
  else
    return query
    select c.id, c.document_id, c.chunk_index, c.content, c.metadata, d.title, d.source_url, d.doc_type, c.factory_id,
           1 - (c.embedding <=> query_embedding), c.section_title, c.section_path, c.source, c.year, c.topic
      from public.kb_chunks c join public.kb_documents d on d.id = c.document_id
     where (c.factory_id is null or c.factory_id = p_factory_id) and d.status = 'ready' and c.embedding is not null
       and (p_model is null or c.embedding_model = p_model)
       and (p_topics is null or cardinality(p_topics) = 0 or c.topic && p_topics)
     order by c.embedding <=> query_embedding
     limit least(greatest(k, 1), 4);
  end if;
end;
$$;
revoke execute on function public.match_chunks from public, anon;
grant execute on function public.match_chunks to authenticated, service_role;
