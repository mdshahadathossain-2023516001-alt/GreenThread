-- Plan 3, phase I: prompts, model routing and AI cost controls.
--   * bills.file_hash: SHA-256 of the uploaded file; the same file again reuses the
--     earlier extraction instead of calling a model
--   * bills.extraction_status: queued bills are sent monthly through the Message
--     Batches API (ai_batches)
--   * ai_usage: tokens and cost of every model call; ai_budgets: a factory's monthly
--     limit (platform-set). Calls stop for a factory past its limit.
--   * passport_texts: AI-written summaries of a passport, kept only when every
--     number in them is in the payload; tied to the payload they describe

-- ---------------------------------------------------------------------------
-- Bills: result cache and deferred (batched) extraction
-- ---------------------------------------------------------------------------
alter table public.bills add column file_hash text check (file_hash ~ '^[0-9a-f]{64}$');
create index bills_file_hash_idx on public.bills (factory_id, file_hash) where file_hash is not null;
alter table public.bills add column extraction_status text not null default 'done'
  check (extraction_status in ('queued', 'batched', 'done', 'failed'));
alter table public.bills add column batch_id uuid;
create index bills_queued_idx on public.bills (extraction_status) where extraction_status in ('queued', 'batched');

-- ---------------------------------------------------------------------------
-- Usage log and budgets
-- ---------------------------------------------------------------------------
create table public.ai_usage (
  id                 bigint generated always as identity primary key,
  factory_id         uuid references public.factories (id) on delete cascade,     -- null: platform task
  user_id            uuid references auth.users (id) on delete set null,
  task               text not null check (task in ('bill_extraction', 'topic', 'passport_writer', 'standards_qa', 'assistant')),
  model              text not null,
  input_tokens       integer not null default 0 check (input_tokens >= 0),
  output_tokens      integer not null default 0 check (output_tokens >= 0),
  cache_read_tokens  integer not null default 0 check (cache_read_tokens >= 0),
  cache_write_tokens integer not null default 0 check (cache_write_tokens >= 0),
  cost_usd           numeric(12, 6) not null default 0 check (cost_usd >= 0),
  batch              boolean not null default false,
  cached_result      boolean not null default false,    -- answered from the result cache: no model call
  outcome            text not null check (outcome in ('ok', 'invalid_output', 'refused', 'error', 'budget_blocked', 'cache_hit')),
  ref                text,                               -- bill id, passport id, thread id ...
  request_id         text,
  created_at         timestamptz not null default now()
);
create index ai_usage_factory_month_idx on public.ai_usage (factory_id, created_at);
alter table public.ai_usage enable row level security;
grant select on public.ai_usage to authenticated;
grant all on public.ai_usage to service_role;
create policy "admins and compliance officers read their factory's AI usage" on public.ai_usage for select to authenticated
  using (factory_id is not null and public.is_member(factory_id, array['factory_admin', 'compliance_officer']));

create table public.ai_budgets (
  factory_id        uuid primary key references public.factories (id) on delete cascade,
  monthly_limit_usd numeric(10, 2) not null check (monthly_limit_usd >= 0),
  updated_at        timestamptz not null default now()
);
alter table public.ai_budgets enable row level security;
grant select on public.ai_budgets to authenticated;
grant all on public.ai_budgets to service_role;
create policy "members read their factory's AI budget" on public.ai_budgets for select to authenticated
  using (public.is_member(factory_id, null));

-- Spend in the factory's local calendar month (Asia/Dhaka unless the factory says otherwise).
create or replace function public.ai_spend(p_factory uuid, p_at timestamptz default now())
returns numeric
language sql stable security invoker set search_path = ''
as $$
  select coalesce(sum(u.cost_usd), 0)
    from public.ai_usage u, public.factories f
   where f.id = p_factory and u.factory_id = p_factory
     and u.created_at >= (date_trunc('month', p_at at time zone f.timezone) at time zone f.timezone)
     and u.created_at < ((date_trunc('month', p_at at time zone f.timezone) + interval '1 month') at time zone f.timezone);
$$;
revoke execute on function public.ai_spend from public, anon;
grant execute on function public.ai_spend to authenticated, service_role;

-- Message Batches submitted by the monthly job (service only)
create table public.ai_batches (
  id                uuid primary key default gen_random_uuid(),
  provider_batch_id text not null unique,
  task              text not null check (task in ('bill_extraction')),
  status            text not null default 'submitted' check (status in ('submitted', 'collected', 'failed')),
  request_count     integer not null check (request_count > 0),
  submitted_at      timestamptz not null default now(),
  collected_at      timestamptz,
  error             text
);
alter table public.ai_batches enable row level security;
grant all on public.ai_batches to service_role;
alter table public.bills add constraint bills_batch_fk foreign key (batch_id) references public.ai_batches (id) on delete set null;

-- ---------------------------------------------------------------------------
-- Passport texts
-- ---------------------------------------------------------------------------
create table public.passport_texts (
  id             uuid primary key default gen_random_uuid(),
  passport_id    uuid not null references public.passports (id) on delete cascade,
  factory_id     uuid not null references public.factories (id) on delete cascade,
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),   -- the payload the text describes
  status         text not null check (status in ('verified', 'rejected')),
  summary_en     text,
  summary_bn     text,
  points         jsonb not null default '[]'::jsonb,       -- [{text, source_ref}]
  attempts       integer not null check (attempts between 1 and 3),
  unverified     jsonb not null default '[]'::jsonb,       -- numbers that were not in the payload (rejected texts)
  model          text not null,
  created_by     uuid references auth.users (id),
  created_at     timestamptz not null default now(),
  check (status = 'rejected' or (summary_en is not null and summary_bn is not null))
);
create index passport_texts_passport_idx on public.passport_texts (passport_id, created_at desc);
alter table public.passport_texts enable row level security;
grant select on public.passport_texts to authenticated;
grant all on public.passport_texts to service_role;
create policy "members read their factory's passport texts" on public.passport_texts for select to authenticated
  using (public.is_member(factory_id, null));

create or replace function public.payload_digest(p jsonb)
returns text language sql immutable set search_path = ''
as $$ select encode(extensions.digest(convert_to(p::text, 'UTF8'), 'sha256'), 'hex') $$;

-- The latest verified text for a published passport, if it still describes the published payload.
create or replace function public.get_public_passport_text(p_slug text)
returns table (summary_en text, summary_bn text, points jsonb, created_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select t.summary_en, t.summary_bn, t.points, t.created_at
    from public.passports p
    join public.passport_texts t on t.passport_id = p.id
   where p.public_slug = p_slug and p.status = 'published' and t.status = 'verified'
     and t.payload_digest = public.payload_digest(p.payload)
   order by t.created_at desc
   limit 1;
$$;
revoke execute on function public.get_public_passport_text from public;
grant execute on function public.get_public_passport_text to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Jobs: queued bills go out on the 1st of each month (01:00 Asia/Dhaka); results
-- are collected hourly (a batch finishes within 24 hours)
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('bill_batch_submit', '0 19 $ * *', $job$select public.call_core('/jobs/bill-batch/submit')$job$);
    perform cron.schedule('bill_batch_collect', '41 * * * *', $job$select public.call_core('/jobs/bill-batch/collect')$job$);
  end if;
end $$;
