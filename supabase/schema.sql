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

-- ##### Incluye migración 003 (control operativo) #####
-- =========================================================
-- 003 · Control operativo: categorías, costos, stock mínimo,
-- vencimientos, recetas, ventas, kardex (movimientos) y merma.
-- Ejecutar una vez en Supabase → SQL Editor (es idempotente).
-- Requiere haber ejecutado antes schema.sql (y 002).
-- =========================================================

-- ---------- 1. Insumos: nuevos campos ----------
alter table public.supplies
  add column if not exists category   text          not null default 'otros',
  add column if not exists supplier   text          not null default '',
  add column if not exists unit_cost  numeric(12,4) not null default 0,
  add column if not exists min_stock  numeric(14,4) not null default 0,
  add column if not exists expires_at date;

-- Más precisión para descontar recetas (ej. 18 g de un saco en libras).
-- (El trigger del kardex depende de la columna: se quita aquí y se recrea abajo.)
drop trigger if exists supplies_log_movement on public.supplies;
alter table public.supplies alter column quantity type numeric(14,4);

alter table public.supplies drop constraint if exists supplies_category_check;
alter table public.supplies add constraint supplies_category_check check (category in
  ('cafe_grano','cafe_molido','lacteos','jarabes','vasos_tapas','panaderia','limpieza','otros'));

alter table public.supplies drop constraint if exists supplies_unit_check;
alter table public.supplies add constraint supplies_unit_check check (unit in
  ('lb','kg','g','oz','galones','litros','ml','bolsas','cajas','unidades'));

alter table public.supplies drop constraint if exists supplies_unit_cost_check;
alter table public.supplies add constraint supplies_unit_cost_check check (unit_cost >= 0);
alter table public.supplies drop constraint if exists supplies_min_stock_check;
alter table public.supplies add constraint supplies_min_stock_check check (min_stock >= 0);

-- ---------- 2. Conversión de unidades ----------
create or replace function public.unit_dim(u text) returns text
language sql immutable as $$
  select case when u in ('lb','kg','g','oz') then 'masa'
              when u in ('galones','litros','ml') then 'volumen'
              else u end  -- bolsas, cajas, unidades: solo se convierten a sí mismas
$$;

create or replace function public.unit_factor(u text) returns numeric
language sql immutable as $$
  select case u when 'lb' then 453.59237 when 'kg' then 1000 when 'g' then 1
                when 'oz' then 28.349523125 when 'galones' then 3785.411784
                when 'litros' then 1000 when 'ml' then 1 else 1 end
$$;

create or replace function public.convert_qty(q numeric, from_u text, to_u text) returns numeric
language sql immutable as $$
  select case when from_u = to_u then q
              when public.unit_dim(from_u) = public.unit_dim(to_u)
                then q * public.unit_factor(from_u) / public.unit_factor(to_u)
              else null end
$$;

-- ---------- 3. Kardex: historial inmutable de movimientos ----------
create table if not exists public.movements (
  id          bigint generated always as identity primary key,
  branch_id   uuid not null references public.branches(id) on delete cascade,
  supply_id   uuid references public.supplies(id) on delete set null,
  supply_code text not null,
  supply_name text not null,
  unit        text not null,
  delta       numeric(14,4) not null,
  stock_after numeric(14,4) not null,
  reason      text not null check (reason in ('venta','compra','merma','traslado','ajuste')),
  note        text not null default '',
  unit_cost   numeric(12,4) not null default 0,
  cost        numeric(14,2) generated always as (round(abs(delta) * unit_cost, 2)) stored,
  sale_id     uuid,
  user_id     uuid,
  user_email  text,
  created_at  timestamptz not null default now()
);
create index if not exists movements_branch_time_idx on public.movements (branch_id, created_at desc);
create index if not exists movements_supply_idx on public.movements (supply_id);

-- Cada cambio de cantidad en supplies queda registrado aquí automáticamente.
-- El motivo y la nota llegan por variables de transacción (fsc.reason, fsc.note,
-- fsc.sale_id) que fijan las funciones de abajo; un cambio directo queda como "ajuste".
create or replace function public.log_supply_movement() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_delta numeric;
  v_reason text;
  v_note text;
  v_sale text;
begin
  v_delta := case when tg_op = 'INSERT' then new.quantity else new.quantity - old.quantity end;
  if v_delta = 0 then return new; end if;
  v_reason := coalesce(nullif(current_setting('fsc.reason', true), ''), 'ajuste');
  v_note := coalesce(nullif(current_setting('fsc.note', true), ''),
                     case when tg_op = 'INSERT' then 'Stock inicial' else 'Edición manual' end);
  v_sale := nullif(current_setting('fsc.sale_id', true), '');
  insert into public.movements
    (branch_id, supply_id, supply_code, supply_name, unit, delta, stock_after,
     reason, note, unit_cost, sale_id, user_id, user_email)
  values
    (new.branch_id, new.id, new.code, new.name, new.unit, v_delta, new.quantity,
     v_reason, v_note, new.unit_cost, v_sale::uuid, auth.uid(), auth.jwt() ->> 'email');
  return new;
end $$;

drop trigger if exists supplies_log_movement on public.supplies;
create trigger supplies_log_movement
  after insert or update of quantity on public.supplies
  for each row execute function public.log_supply_movement();

-- Inmutable: el personal solo puede LEER. Nadie inserta, edita ni borra desde la app.
alter table public.movements enable row level security;
drop policy if exists "staff read movements" on public.movements;
create policy "staff read movements" on public.movements for select to authenticated using (true);
revoke insert, update, delete, truncate on public.movements from anon, authenticated;
revoke all on public.movements from anon;

-- ---------- 4. Botones + / − (ahora quedan en el kardex como Ajuste) ----------
create or replace function public.adjust_supply_quantity(p_id uuid, p_delta numeric)
returns setof public.supplies
language plpgsql security invoker as $$
begin
  perform set_config('fsc.reason', 'ajuste', true);
  perform set_config('fsc.note', 'Botones + / -', true);
  return query
    update public.supplies set quantity = greatest(0, quantity + p_delta)
     where id = p_id returning *;
end $$;

-- ---------- 5. Compra / Merma / Ajuste por conteo ----------
create or replace function public.register_movement(
  p_supply_id uuid, p_reason text, p_quantity numeric,
  p_note text default '', p_unit_cost numeric default null)
returns setof public.supplies
language plpgsql security invoker as $$
declare
  s public.supplies;
  v_new numeric;
begin
  if auth.uid() is null then raise exception 'Sesión requerida' using errcode = '42501'; end if;
  if p_quantity is null or p_quantity < 0 then raise exception 'La cantidad no es válida.'; end if;
  select * into s from public.supplies where id = p_supply_id for update;
  if not found then raise exception 'El insumo ya no existe.'; end if;

  if p_reason = 'compra' then
    if p_quantity = 0 then raise exception 'La cantidad debe ser mayor que 0.'; end if;
    v_new := s.quantity + p_quantity;
    if p_unit_cost is not null and p_unit_cost >= 0 then
      update public.supplies set unit_cost = p_unit_cost where id = s.id;
    end if;
  elsif p_reason = 'merma' then
    if p_quantity = 0 then raise exception 'La cantidad debe ser mayor que 0.'; end if;
    if p_quantity > s.quantity then
      raise exception 'Stock insuficiente: solo hay % % de %.', trim_scale(s.quantity), s.unit, s.name;
    end if;
    v_new := s.quantity - p_quantity;
  elsif p_reason = 'ajuste' then
    v_new := p_quantity;  -- stock contado físicamente
  else
    raise exception 'Motivo no válido: %', p_reason;
  end if;

  perform set_config('fsc.reason', p_reason, true);
  perform set_config('fsc.note', coalesce(nullif(trim(p_note), ''),
    case p_reason when 'compra' then 'Compra' when 'merma' then 'Merma' else 'Conteo físico' end), true);
  return query update public.supplies set quantity = v_new where id = s.id returning *;
end $$;

-- ---------- 6. Traslado entre sucursales ----------
create or replace function public.transfer_supply(
  p_supply_id uuid, p_to_branch uuid, p_quantity numeric, p_note text default '')
returns setof public.supplies
language plpgsql security invoker as $$
declare
  s public.supplies;
  d public.supplies;
  v_from text;
  v_to text;
  v_in numeric;
  v_extra text := case when coalesce(p_note, '') <> '' then ' · ' || p_note else '' end;
begin
  if auth.uid() is null then raise exception 'Sesión requerida' using errcode = '42501'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'La cantidad debe ser mayor que 0.'; end if;
  select * into s from public.supplies where id = p_supply_id for update;
  if not found then raise exception 'El insumo ya no existe.'; end if;
  if s.branch_id = p_to_branch then raise exception 'Elige una sucursal de destino diferente.'; end if;
  if p_quantity > s.quantity then
    raise exception 'Stock insuficiente: solo hay % % de %.', trim_scale(s.quantity), s.unit, s.name;
  end if;
  select name into v_from from public.branches where id = s.branch_id;
  select name into v_to from public.branches where id = p_to_branch;
  if v_to is null then raise exception 'La sucursal de destino no existe.'; end if;

  select * into d from public.supplies where branch_id = p_to_branch and code = s.code for update;

  perform set_config('fsc.reason', 'traslado', true);
  perform set_config('fsc.note', 'Hacia ' || v_to || v_extra, true);
  update public.supplies set quantity = quantity - p_quantity where id = s.id;

  perform set_config('fsc.note', 'Desde ' || v_from || v_extra, true);
  if d.id is not null then
    v_in := public.convert_qty(p_quantity, s.unit, d.unit);
    if v_in is null then
      raise exception 'No se puede convertir % a % (unidad del insumo en %).', s.unit, d.unit, v_to;
    end if;
    update public.supplies set quantity = quantity + v_in where id = d.id;
  else
    insert into public.supplies
      (branch_id, code, name, description, image_url, quantity, unit, category, supplier, unit_cost, min_stock, expires_at)
    values
      (p_to_branch, s.code, s.name, s.description, s.image_url, p_quantity, s.unit, s.category,
       s.supplier, s.unit_cost, s.min_stock, s.expires_at);
  end if;

  return query select * from public.supplies where id = s.id;
end $$;

-- ---------- 7. Recetas (escandallo) ----------
create table if not exists public.recipes (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique check (length(trim(name)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Los ingredientes apuntan al CÓDIGO del insumo, así una receta sirve para
-- todas las sucursales (cada una descuenta su propio CAF-001, LEC-002…).
create table if not exists public.recipe_items (
  id          bigint generated always as identity primary key,
  recipe_id   uuid not null references public.recipes(id) on delete cascade,
  supply_code text not null,
  quantity    numeric(14,4) not null check (quantity > 0),
  unit        text not null check (unit in
                ('lb','kg','g','oz','galones','litros','ml','bolsas','cajas','unidades'))
);
create index if not exists recipe_items_recipe_idx on public.recipe_items (recipe_id);

alter table public.recipes enable row level security;
alter table public.recipe_items enable row level security;
drop policy if exists "staff all recipes" on public.recipes;
drop policy if exists "staff all recipe_items" on public.recipe_items;
create policy "staff all recipes" on public.recipes for all to authenticated using (true) with check (true);
create policy "staff all recipe_items" on public.recipe_items for all to authenticated using (true) with check (true);
revoke all on public.recipes, public.recipe_items from anon;

-- Guarda receta + ingredientes en una sola transacción.
create or replace function public.save_recipe(p_id uuid, p_name text, p_items jsonb)
returns uuid
language plpgsql security invoker as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Sesión requerida' using errcode = '42501'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'El nombre del producto es obligatorio.'; end if;
  if p_id is null then
    insert into public.recipes (name) values (trim(p_name)) returning id into v_id;
  else
    update public.recipes set name = trim(p_name), updated_at = now() where id = p_id returning id into v_id;
    if v_id is null then raise exception 'La receta ya no existe.'; end if;
  end if;
  delete from public.recipe_items where recipe_id = v_id;
  insert into public.recipe_items (recipe_id, supply_code, quantity, unit)
    select v_id, upper(trim(x ->> 'supply_code')), (x ->> 'quantity')::numeric, x ->> 'unit'
      from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x;
  return v_id;
end $$;

-- ---------- 8. Ventas con descuento automático ----------
create table if not exists public.sales (
  id          uuid primary key default gen_random_uuid(),
  branch_id   uuid not null references public.branches(id) on delete cascade,
  recipe_id   uuid references public.recipes(id) on delete set null,
  recipe_name text not null,
  quantity    integer not null check (quantity > 0),
  user_id     uuid default auth.uid(),
  user_email  text default (auth.jwt() ->> 'email'),
  created_at  timestamptz not null default now()
);
create index if not exists sales_branch_time_idx on public.sales (branch_id, created_at desc);

alter table public.sales enable row level security;
drop policy if exists "staff read sales" on public.sales;
drop policy if exists "staff insert sales" on public.sales;
create policy "staff read sales" on public.sales for select to authenticated using (true);
create policy "staff insert sales" on public.sales for insert to authenticated with check (user_id = auth.uid());
revoke update, delete, truncate on public.sales from anon, authenticated;
revoke all on public.sales from anon;

-- p_items: [{"recipe_id": "...", "qty": 2}, ...]
-- Descuenta cada ingrediente (convirtiendo unidades). Si falta stock, deja el
-- insumo en 0 y devuelve una advertencia: la venta ya ocurrió en barra.
create or replace function public.register_sale(p_branch_id uuid, p_items jsonb)
returns jsonb
language plpgsql security invoker as $$
declare
  it jsonb;
  r public.recipes;
  ri public.recipe_items;
  s public.supplies;
  v_qty integer;
  v_need numeric;
  v_sale uuid;
  v_warn text[] := '{}';
  v_touched uuid[] := '{}';
  v_count integer := 0;
begin
  if auth.uid() is null then raise exception 'Sesión requerida' using errcode = '42501'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La venta está vacía.';
  end if;

  for it in select * from jsonb_array_elements(p_items) loop
    v_qty := (it ->> 'qty')::integer;
    if v_qty is null or v_qty <= 0 then continue; end if;
    select * into r from public.recipes where id = (it ->> 'recipe_id')::uuid;
    if not found then v_warn := array_append(v_warn, 'Una receta del ticket ya no existe.'::text); continue; end if;

    insert into public.sales (branch_id, recipe_id, recipe_name, quantity)
      values (p_branch_id, r.id, r.name, v_qty) returning id into v_sale;
    v_count := v_count + v_qty;

    perform set_config('fsc.reason', 'venta', true);
    perform set_config('fsc.note', 'Venta: ' || v_qty || ' × ' || r.name, true);
    perform set_config('fsc.sale_id', v_sale::text, true);

    for ri in select * from public.recipe_items where recipe_id = r.id loop
      select * into s from public.supplies
        where branch_id = p_branch_id and code = ri.supply_code for update;
      if not found then
        v_warn := array_append(v_warn, format('%s: el insumo %s no existe en esta sucursal.', r.name, ri.supply_code));
        continue;
      end if;
      v_need := public.convert_qty(ri.quantity * v_qty, ri.unit, s.unit);
      if v_need is null then
        v_warn := array_append(v_warn, format('%s: no se puede convertir %s a %s (%s).', r.name, ri.unit, s.unit, s.name));
        continue;
      end if;
      if v_need > s.quantity then
        v_warn := array_append(v_warn, format('Stock insuficiente de %s: se necesitaban %s %s y había %s.',
                                   s.name, trim_scale(round(v_need, 3)), s.unit, trim_scale(s.quantity)));
      end if;
      update public.supplies set quantity = greatest(0, quantity - v_need) where id = s.id;
      v_touched := array_append(v_touched, s.id);
    end loop;
  end loop;

  perform set_config('fsc.reason', '', true);
  perform set_config('fsc.note', '', true);
  perform set_config('fsc.sale_id', '', true);

  return jsonb_build_object(
    'units', v_count,
    'warnings', to_jsonb(v_warn),
    'supplies', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
                   from public.supplies x where x.id = any(v_touched)));
end $$;

-- ---------- 9. Permisos de las funciones ----------
revoke all on function public.adjust_supply_quantity(uuid, numeric) from public, anon;
revoke all on function public.register_movement(uuid, text, numeric, text, numeric) from public, anon;
revoke all on function public.transfer_supply(uuid, uuid, numeric, text) from public, anon;
revoke all on function public.save_recipe(uuid, text, jsonb) from public, anon;
revoke all on function public.register_sale(uuid, jsonb) from public, anon;
grant execute on function public.adjust_supply_quantity(uuid, numeric) to authenticated;
grant execute on function public.register_movement(uuid, text, numeric, text, numeric) to authenticated;
grant execute on function public.transfer_supply(uuid, uuid, numeric, text) to authenticated;
grant execute on function public.save_recipe(uuid, text, jsonb) to authenticated;
grant execute on function public.register_sale(uuid, jsonb) to authenticated;
