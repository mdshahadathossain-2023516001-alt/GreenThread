-- Add-on phase A: the AI4I machine-fault classifier is stored in ml_models as kind 'fault'.
-- Row-level security is unchanged: factory models are readable by factory_admin,
-- energy_manager and auditor of that factory; global models (factory_id null) by any signed-in user.
alter table public.ml_models drop constraint if exists ml_models_kind_check;
alter table public.ml_models add constraint ml_models_kind_check check (kind in ('forecast', 'anomaly', 'fault'));
