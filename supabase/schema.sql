-- =========================================================
-- Five Star Coffee · Inventario de insumos
-- Ejecutar en Supabase → SQL Editor (es idempotente).
-- =========================================================

create extension if not exists pgcrypto;

-- ---------- Sucursales / bodegas ----------
create table if not exists public.branches (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique check (length(trim(name)) > 0),
  created_at timestamptz not null default now()
);

-- ---------- Insumos (stock independiente por sucursal) ----------
create table if not exists public.supplies (
  id           uuid primary key default gen_random_uuid(),
  branch_id    uuid not null references public.branches(id) on delete cascade,
  code         text not null check (length(trim(code)) > 0),
  name         text not null check (length(trim(name)) > 0),
  description  text not null default '',
  image_url    text,
  quantity     numeric(12,3) not null default 0 check (quantity >= 0),
  unit         text not null default 'unidades'
               check (unit in ('lb','kg','bolsas','galones','litros','cajas','unidades')),
  out_of_stock boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (branch_id, code)
);
create index if not exists supplies_branch_idx on public.supplies (branch_id, name);

-- updated_at automático
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$ begin new.updated_at := now(); return new; end $$;

drop trigger if exists supplies_touch on public.supplies;
create trigger supplies_touch before update on public.supplies
  for each row execute function public.touch_updated_at();

-- Suma/resta atómica de stock (usada por los botones + / −). Nunca baja de 0.
create or replace function public.adjust_supply_quantity(p_id uuid, p_delta numeric)
returns setof public.supplies
language sql security invoker as $$
  update public.supplies
     set quantity     = greatest(0, quantity + p_delta),
         out_of_stock = case when p_delta > 0 then false else out_of_stock end
   where id = p_id
  returning *;
$$;
revoke all on function public.adjust_supply_quantity(uuid, numeric) from public, anon;
grant execute on function public.adjust_supply_quantity(uuid, numeric) to authenticated;

-- ---------- Seguridad (RLS): solo personal con sesión iniciada ----------
alter table public.branches enable row level security;
alter table public.supplies enable row level security;

drop policy if exists "staff read branches"   on public.branches;
drop policy if exists "staff insert branches" on public.branches;
drop policy if exists "staff update branches" on public.branches;
drop policy if exists "staff delete branches" on public.branches;
create policy "staff read branches"   on public.branches for select to authenticated using (true);
create policy "staff insert branches" on public.branches for insert to authenticated with check (true);
create policy "staff update branches" on public.branches for update to authenticated using (true) with check (true);
create policy "staff delete branches" on public.branches for delete to authenticated using (true);

drop policy if exists "staff all supplies" on public.supplies;
create policy "staff all supplies" on public.supplies for all to authenticated using (true) with check (true);

revoke all on public.branches, public.supplies from anon;

-- ---------- Tiempo real (sincroniza varios teléfonos) ----------
do $$ begin
  alter publication supabase_realtime add table public.supplies;
exception when duplicate_object then null; end $$;

-- ---------- Storage: fotos de insumos ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('insumos', 'insumos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

drop policy if exists "staff read insumos"   on storage.objects;
drop policy if exists "staff upload insumos" on storage.objects;
drop policy if exists "staff update insumos" on storage.objects;
drop policy if exists "staff delete insumos" on storage.objects;
create policy "staff read insumos" on storage.objects for select to authenticated
  using (bucket_id = 'insumos');
create policy "staff upload insumos" on storage.objects for insert to authenticated
  with check (bucket_id = 'insumos');
create policy "staff update insumos" on storage.objects for update to authenticated
  using (bucket_id = 'insumos');
create policy "staff delete insumos" on storage.objects for delete to authenticated
  using (bucket_id = 'insumos');

-- ---------- Datos iniciales ----------
insert into public.branches (name) values ('Sucursal Principal') on conflict (name) do nothing;
