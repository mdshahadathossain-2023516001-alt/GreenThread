-- The product catalogue: every signed-in buyer sees the products a factory chose to list, so a
-- new buyer has something to look at. Only orders with a published passport can be listed; the
-- figures come from that signed passport. Nothing is listed until a factory admin lists it.

create table public.catalogue_listings (
  id         uuid primary key default gen_random_uuid(),
  order_id   uuid not null unique,
  factory_id uuid not null,
  listed_by  uuid references auth.users (id) on delete set null,
  listed_at  timestamptz not null default now(),
  foreign key (order_id, factory_id) references public.orders (id, factory_id) on delete cascade
);
create index catalogue_listings_factory on public.catalogue_listings (factory_id);
create index catalogue_listings_recent on public.catalogue_listings (listed_at desc, id desc);

alter table public.catalogue_listings enable row level security;
revoke all on public.catalogue_listings from anon, authenticated;
grant select, delete on public.catalogue_listings to authenticated;
grant insert (order_id, factory_id, listed_by) on public.catalogue_listings to authenticated;
grant all on public.catalogue_listings to service_role;

-- the same roles as sharing an order: these read, only a factory admin changes
create policy "roles read listings" on public.catalogue_listings for select to authenticated
  using (public.is_member(factory_id, array['factory_admin', 'merchandiser', 'auditor']));
create policy "admins list products" on public.catalogue_listings for insert to authenticated
  with check (public.is_member(factory_id, array['factory_admin']) and listed_by = (select auth.uid())
              and exists (select 1 from public.passports p where p.order_id = catalogue_listings.order_id and p.status = 'published'));
create policy "admins take products off" on public.catalogue_listings for delete to authenticated
  using (public.is_member(factory_id, array['factory_admin']));
create policy "blocked accounts are shut out" on public.catalogue_listings as restrictive for all to authenticated
  using ((select public.account_open()));

create trigger account_must_be_active before insert or update or delete on public.catalogue_listings
  for each statement execute function public.guard_account_write();
create trigger audit_catalogue_listings after insert or update or delete on public.catalogue_listings
  for each row execute function public.audit_row();

-- What buyers see. No PO number, quantity, buyer, line, energy or cost here. (The passport page
-- itself, open to anyone with its link since it was published, does show the PO number and the
-- quantity; the app says so before a factory lists a product.)
create or replace function public.product_catalogue()
returns table (id uuid, listed_at timestamptz, public_slug text, product text, factory text, city text, country text,
               kg_co2e_per_piece double precision, source_type text, data_quality jsonb, published_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select c.id, c.listed_at, p.public_slug, p.payload -> 'order' ->> 'product', p.payload -> 'factory' ->> 'name',
         p.payload -> 'factory' ->> 'city', p.payload -> 'factory' ->> 'country',
         -- the number and its source type only: the figure's own source_ref names the PO and quantity
         public.pv_value(p.payload -> 'emissions' -> 'kg_co2e_per_piece'), p.payload -> 'emissions' -> 'kg_co2e_per_piece' ->> 'source_type',
         p.payload -> 'data_quality', p.published_at
    from public.catalogue_listings c
    join public.passports p on p.order_id = c.order_id and p.status = 'published'
   where public.my_confirmed_email() is not null;   -- signed in, confirmed and not blocked
$$;
revoke execute on function public.product_catalogue from public, anon;
grant execute on function public.product_catalogue to authenticated;
