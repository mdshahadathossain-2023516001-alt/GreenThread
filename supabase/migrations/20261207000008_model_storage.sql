-- Model files live in Supabase Storage, and ml_models says exactly where.
--   * file_path is the full Storage path: models/{factory_id|global}/{kind}/{version}.json
--   * storage_backend records where the file was written: 'supabase' (Storage) or
--     'local' (offline development and tests only, ALLOW_LOCAL_MODEL_STORAGE=1)
--   * missing_at is set when a model's file cannot be found; the model is then
--     skipped and a replacement trained (the row stays for the audit trail)

alter table public.ml_models add column storage_backend text check (storage_backend in ('supabase', 'local'));
alter table public.ml_models add column missing_at timestamptz;

-- rows written before this migration stored the path inside the bucket
update public.ml_models set file_path = 'models/' || file_path
 where file_path is not null and file_path not like 'models/%';
alter table public.ml_models add constraint ml_models_storage_path
  check (file_path is null or file_path like 'models/%');

drop index if exists public.ml_models_lookup_idx;
create index ml_models_lookup_idx on public.ml_models (kind, factory_id, created_at desc) where missing_at is null;
