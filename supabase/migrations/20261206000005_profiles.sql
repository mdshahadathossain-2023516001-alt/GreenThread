-- Add-on phase E: each user's interface language (Bangla or English).
create table public.profiles (
  user_id            uuid primary key references auth.users (id) on delete cascade,
  preferred_language text not null default 'en' check (preferred_language in ('en', 'bn')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;
grant select, insert on public.profiles to authenticated;
grant update (preferred_language) on public.profiles to authenticated;
grant all on public.profiles to service_role;

create policy "users read own profile" on public.profiles for select to authenticated using (user_id = auth.uid());
create policy "users create own profile" on public.profiles for insert to authenticated with check (user_id = auth.uid());
create policy "users update own profile" on public.profiles for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
