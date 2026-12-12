-- Plan 3, phase H: knowledge base by section, tagged, top-4 retrieval.
--   * chunks keep their section (title and path, e.g. "Scope 2 Guidance > 6.1"), source,
--     year and topics, and the embedding model that produced them
--   * a 1,024-dimension column for BGE-M3 (with its own HNSW index) next to the
--     1,536-dimension column for text-embedding-3-small
--   * match_chunks filters by topic and returns at most 4 passages
--   * doc_type 'reference': tables generated from the database (emission factors,
--     BERC tariffs) so answers match the calculations

alter table public.kb_documents add column year integer check (year between 1900 and 2100);
alter table public.kb_documents add column topics text[] not null default '{}';
alter table public.kb_documents add column version text;           -- e.g. PEFCR version and date
alter table public.kb_documents drop constraint if exists kb_documents_doc_type_check;
alter table public.kb_documents add constraint kb_documents_doc_type_check
  check (doc_type in ('standard', 'regulation', 'buyer_code', 'internal', 'reference'));

alter table public.kb_chunks add column section_title text;
alter table public.kb_chunks add column section_path text;
alter table public.kb_chunks add column source text;
alter table public.kb_chunks add column year integer;
alter table public.kb_chunks add column topic text[] not null default '{}';
alter table public.kb_chunks add column embedding_model text not null default 'text-embedding-3-small';
alter table public.kb_chunks add column embedding_bge extensions.vector(1024);
alter table public.kb_chunks alter column embedding drop not null;
alter table public.kb_chunks add constraint kb_chunks_has_embedding check (embedding is not null or embedding_bge is not null);
create index kb_chunks_embedding_bge_idx on public.kb_chunks using hnsw (embedding_bge extensions.vector_cosine_ops);
create index kb_chunks_topic_idx on public.kb_chunks using gin (topic);

-- Top passages by cosine similarity, as the calling user (RLS applies), optionally
-- within topics. The query vector's size picks the column: 1,536 = OpenAI
-- text-embedding-3-small, 1,024 = BGE-M3. Never more than 4 passages.
drop function if exists public.match_chunks(extensions.vector, uuid, integer);
create function public.match_chunks(query_embedding extensions.vector, p_factory_id uuid, k integer default 4,
                                    p_topics text[] default null)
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
       and (p_topics is null or cardinality(p_topics) = 0 or c.topic && p_topics)
     order by c.embedding_bge <=> query_embedding
     limit least(greatest(k, 1), 4);
  else
    return query
    select c.id, c.document_id, c.chunk_index, c.content, c.metadata, d.title, d.source_url, d.doc_type, c.factory_id,
           1 - (c.embedding <=> query_embedding), c.section_title, c.section_path, c.source, c.year, c.topic
      from public.kb_chunks c join public.kb_documents d on d.id = c.document_id
     where (c.factory_id is null or c.factory_id = p_factory_id) and d.status = 'ready' and c.embedding is not null
       and (p_topics is null or cardinality(p_topics) = 0 or c.topic && p_topics)
     order by c.embedding <=> query_embedding
     limit least(greatest(k, 1), 4);
  end if;
end;
$$;
revoke execute on function public.match_chunks from public, anon;
grant execute on function public.match_chunks to authenticated, service_role;
