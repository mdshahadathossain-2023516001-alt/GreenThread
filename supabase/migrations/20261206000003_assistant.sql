-- Add-on phase C: compliance assistant (LangChain + pgvector).
--
-- kb_documents        standards, regulations, buyer codes and internal documents;
--                     factory_id null = shared public document (GHG Protocol, ESPR, ...)
-- kb_chunks           1,000-character passages with 1,536-dimension embeddings
--                     (OpenAI text-embedding-3-small); factory_id copied from the
--                     document for row-level security
-- match_chunks()      top-k passages by cosine similarity, as the calling user
-- assistant_threads / assistant_messages   saved conversations, private to their author

create extension if not exists vector with schema extensions;

create table public.kb_documents (
  id           uuid primary key default gen_random_uuid(),
  factory_id   uuid references public.factories (id) on delete cascade,   -- null = shared public document
  title        text not null check (length(trim(title)) between 1 and 300),
  source_url   text,
  doc_type     text not null default 'internal' check (doc_type in ('standard', 'regulation', 'buyer_code', 'internal')),
  language     text not null default 'en' check (language in ('en', 'bn')),
  storage_path text,
  status       text not null default 'indexing' check (status in ('indexing', 'ready', 'failed')),
  chunk_count  integer not null default 0,
  error        text,
  uploaded_by  uuid references auth.users (id),
  uploaded_at  timestamptz not null default now()
);
create index kb_documents_factory_idx on public.kb_documents (factory_id);

create table public.kb_chunks (
  id          bigserial primary key,
  document_id uuid not null references public.kb_documents (id) on delete cascade,
  factory_id  uuid references public.factories (id) on delete cascade,
  chunk_index integer not null,
  content     text not null,
  metadata    jsonb not null default '{}'::jsonb,      -- page number, section
  embedding   extensions.vector(1536) not null,
  unique (document_id, chunk_index)
);
create index kb_chunks_embedding_idx on public.kb_chunks using hnsw (embedding extensions.vector_cosine_ops);
create index kb_chunks_factory_idx on public.kb_chunks (factory_id);

create table public.assistant_threads (
  id          uuid primary key default gen_random_uuid(),
  factory_id  uuid not null references public.factories (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  title       text not null default 'New conversation',
  language    text not null default 'en' check (language in ('en', 'bn')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index assistant_threads_user_idx on public.assistant_threads (user_id, factory_id, updated_at desc);

create table public.assistant_messages (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid not null references public.assistant_threads (id) on delete cascade,
  factory_id  uuid not null references public.factories (id) on delete cascade,
  role        text not null check (role in ('user', 'assistant')),
  content     text not null,
  citations   jsonb not null default '[]'::jsonb,
  tool_calls  jsonb not null default '[]'::jsonb,
  not_found   boolean not null default false,
  created_at  timestamptz not null default now()
);
create index assistant_messages_thread_idx on public.assistant_messages (thread_id, created_at);

-- ---------------------------------------------------------------------------
-- Similarity search. SECURITY INVOKER: row-level security on kb_chunks limits
-- results to shared documents and the caller's own factories.
-- ---------------------------------------------------------------------------
create or replace function public.match_chunks(query_embedding extensions.vector, p_factory_id uuid, k integer default 6)
returns table (id bigint, document_id uuid, chunk_index integer, content text, metadata jsonb, title text,
               source_url text, doc_type text, factory_id uuid, similarity double precision)
language sql stable security invoker set search_path = public, extensions
as $$
  select c.id, c.document_id, c.chunk_index, c.content, c.metadata, d.title, d.source_url, d.doc_type, c.factory_id,
         1 - (c.embedding <=> query_embedding) as similarity
    from public.kb_chunks c
    join public.kb_documents d on d.id = c.document_id
   where (c.factory_id is null or c.factory_id = p_factory_id) and d.status = 'ready'
   order by c.embedding <=> query_embedding
   limit least(greatest(k, 1), 50);
$$;

-- ---------------------------------------------------------------------------
-- Grants and row-level security
-- ---------------------------------------------------------------------------
alter table public.kb_documents enable row level security;
alter table public.kb_chunks enable row level security;
alter table public.assistant_threads enable row level security;
alter table public.assistant_messages enable row level security;

revoke all on public.kb_documents, public.kb_chunks, public.assistant_threads, public.assistant_messages from anon, authenticated;
grant select, delete on public.kb_documents to authenticated;
grant select on public.kb_chunks to authenticated;
grant select, delete on public.assistant_threads to authenticated;
grant update (title) on public.assistant_threads to authenticated;
grant select on public.assistant_messages to authenticated;
grant all on public.kb_documents, public.kb_chunks, public.assistant_threads, public.assistant_messages to service_role;
grant usage, select on sequence public.kb_chunks_id_seq to service_role;
revoke execute on function public.match_chunks from public, anon;
grant execute on function public.match_chunks to authenticated, service_role;

create policy "read shared or own factory documents" on public.kb_documents for select to authenticated
  using (factory_id is null or public.is_member(factory_id));
create policy "admins delete factory documents" on public.kb_documents for delete to authenticated
  using (factory_id is not null and public.is_member(factory_id, array['factory_admin']));

create policy "read shared or own factory chunks" on public.kb_chunks for select to authenticated
  using (factory_id is null or public.is_member(factory_id));

create policy "authors read own threads" on public.assistant_threads for select to authenticated
  using (user_id = auth.uid() and public.is_member(factory_id));
create policy "authors rename own threads" on public.assistant_threads for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "authors delete own threads" on public.assistant_threads for delete to authenticated
  using (user_id = auth.uid());

create policy "authors read own messages" on public.assistant_messages for select to authenticated
  using (exists (select 1 from public.assistant_threads t where t.id = assistant_messages.thread_id));

do $$
declare t text;
begin
  foreach t in array array['kb_documents'] loop
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I
                    for each row execute function public.audit_row()', t);
  end loop;
end $$;

-- Storage bucket for uploaded source documents (Supabase only): first folder is
-- the factory id, or 'shared' for public documents.
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values ('kb', 'kb', false) on conflict (id) do nothing;
    if not exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'members read kb files') then
      create policy "members read kb files" on storage.objects for select to authenticated
        using (bucket_id = 'kb' and case when (storage.foldername(name))[1] = 'shared' then true
                                          else public.is_member(((storage.foldername(name))[1])::uuid) end);
    end if;
  end if;
end $$;
