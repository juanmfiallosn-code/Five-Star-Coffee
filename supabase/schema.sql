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

-- ##### Incluye migración 004 (equipo y control) #####
-- =========================================================
-- 004 · Equipo y control: roles y permisos, conteo físico,
-- consumo teórico vs. real, precio y margen de recetas, costo
-- promedio ponderado, pedidos a proveedores, reportes y alertas.
-- Ejecutar una vez en Supabase → SQL Editor (es idempotente).
-- Requiere haber ejecutado antes schema.sql, 002 y 003.
--
-- IMPORTANTE: al ejecutarla por primera vez, TODOS los usuarios que
-- ya existen quedan como Administrador (para que nadie pierda el
-- acceso). Después, en la app → ⚙ Ajustes → Equipo, asigna a cada
-- persona su rol y sus sucursales.
-- =========================================================

-- ---------- 1. Equipo: rol y sucursales de cada usuario ----------
create table if not exists public.staff (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  email      text not null default '',
  name       text not null default '',
  role       text not null default 'barista' check (role in ('admin','encargado','barista')),
  branches   uuid[] not null default '{}',   -- vacío = ninguna (el administrador ve todas)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Primera vez: los usuarios existentes quedan como administradores.
insert into public.staff (user_id, email, role)
select u.id, coalesce(u.email, ''), 'admin' from auth.users u
 where not exists (select 1 from public.staff);

create or replace function public.fsc_rank(r text) returns int
language sql immutable as $$
  select case r when 'admin' then 3 when 'encargado' then 2 when 'barista' then 1 else 0 end
$$;

-- ¿El usuario actual tiene al menos el rol p_min (y acceso a la sucursal p_branch)?
create or replace function public.fsc_can(p_min text, p_branch uuid default null) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.staff s
     where s.user_id = auth.uid()
       and public.fsc_rank(s.role) >= public.fsc_rank(p_min)
       and (p_branch is null or s.role = 'admin' or p_branch = any(s.branches)))
$$;

create or replace function public.fsc_require(p_min text, p_branch uuid default null) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sesión requerida' using errcode = '42501'; end if;
  if not public.fsc_can(p_min, p_branch) then
    raise exception 'No tienes permiso para esta acción%.',
      case p_min when 'admin' then ' (solo administradores)'
                 when 'encargado' then ' (requiere encargado o administrador)' else '' end
      using errcode = '42501';
  end if;
end $$;

-- Datos del usuario actual (rol, sucursales). null = sin acceso.
create or replace function public.my_staff() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('role', role, 'branches', branches, 'name', name, 'email', email)
    from public.staff where user_id = auth.uid()
$$;

-- Lista de usuarios (los crea el dueño en Supabase → Authentication) con su rol.
create or replace function public.list_staff()
returns table (user_id uuid, email text, name text, role text, branches uuid[], last_sign_in_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.fsc_require('admin');
  return query
    select u.id, u.email::text, coalesce(s.name, ''), s.role, coalesce(s.branches, '{}'::uuid[]), u.last_sign_in_at
      from auth.users u left join public.staff s on s.user_id = u.id
     order by public.fsc_rank(s.role) desc, u.email;
end $$;

-- Asigna rol y sucursales. p_role = null quita el acceso.
create or replace function public.set_staff(p_user uuid, p_role text, p_branches uuid[] default '{}', p_name text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text;
begin
  perform public.fsc_require('admin');
  if p_role is not null and p_role not in ('admin','encargado','barista') then
    raise exception 'Rol no válido.';
  end if;
  if p_role is distinct from 'admin'
     and exists (select 1 from public.staff where user_id = p_user and role = 'admin')
     and (select count(*) from public.staff where role = 'admin') <= 1 then
    raise exception 'Debe quedar al menos un administrador.';
  end if;
  if p_role is null then
    delete from public.staff where user_id = p_user;
    return;
  end if;
  select email into v_email from auth.users where id = p_user;
  if v_email is null then raise exception 'El usuario no existe.'; end if;
  insert into public.staff (user_id, email, name, role, branches)
  values (p_user, v_email, coalesce(trim(p_name), ''), p_role, coalesce(p_branches, '{}'))
  on conflict (user_id) do update
    set email = excluded.email, name = excluded.name, role = excluded.role,
        branches = excluded.branches, updated_at = now();
end $$;

alter table public.staff enable row level security;
drop policy if exists "staff read self" on public.staff;
create policy "staff read self" on public.staff for select to authenticated
  using (user_id = auth.uid() or public.fsc_can('admin'));
revoke insert, update, delete, truncate on public.staff from anon, authenticated;
revoke all on public.staff from anon;

-- ---------- 2. Permisos por rol (RLS) ----------
-- Barista: ver su sucursal, registrar ventas y mermas.
-- Encargado: + compras, traslados, ajustes, conteos y pedidos.
-- Administrador: + insumos, costos, recetas, sucursales, equipo y alertas.
drop policy if exists "staff read branches"   on public.branches;
drop policy if exists "staff insert branches" on public.branches;
drop policy if exists "staff update branches" on public.branches;
drop policy if exists "staff delete branches" on public.branches;
drop policy if exists "role read branches"    on public.branches;
drop policy if exists "admin write branches"  on public.branches;
create policy "role read branches" on public.branches for select to authenticated
  using (public.fsc_can('barista', id));
create policy "admin write branches" on public.branches for all to authenticated
  using (public.fsc_can('admin')) with check (public.fsc_can('admin'));

drop policy if exists "staff all supplies"  on public.supplies;
drop policy if exists "role read supplies"  on public.supplies;
drop policy if exists "admin write supplies" on public.supplies;
create policy "role read supplies" on public.supplies for select to authenticated
  using (public.fsc_can('barista', branch_id));
-- Las cantidades las cambian las funciones de abajo (con su propio control de rol).
create policy "admin write supplies" on public.supplies for all to authenticated
  using (public.fsc_can('admin', branch_id)) with check (public.fsc_can('admin', branch_id));

drop policy if exists "staff read movements" on public.movements;
drop policy if exists "role read movements"  on public.movements;
create policy "role read movements" on public.movements for select to authenticated
  using (public.fsc_can('barista', branch_id));

drop policy if exists "staff read sales"   on public.sales;
drop policy if exists "staff insert sales" on public.sales;
drop policy if exists "role read sales"    on public.sales;
create policy "role read sales" on public.sales for select to authenticated
  using (public.fsc_can('barista', branch_id));
revoke insert, update, delete, truncate on public.sales from anon, authenticated;

drop policy if exists "staff all recipes"      on public.recipes;
drop policy if exists "staff all recipe_items" on public.recipe_items;
drop policy if exists "role read recipes"      on public.recipes;
drop policy if exists "role read recipe_items" on public.recipe_items;
drop policy if exists "admin write recipes"      on public.recipes;
drop policy if exists "admin write recipe_items" on public.recipe_items;
create policy "role read recipes" on public.recipes for select to authenticated using (public.fsc_can('barista'));
create policy "role read recipe_items" on public.recipe_items for select to authenticated using (public.fsc_can('barista'));
create policy "admin write recipes" on public.recipes for all to authenticated
  using (public.fsc_can('admin')) with check (public.fsc_can('admin'));
create policy "admin write recipe_items" on public.recipe_items for all to authenticated
  using (public.fsc_can('admin')) with check (public.fsc_can('admin'));

drop policy if exists "staff upload insumos" on storage.objects;
drop policy if exists "staff update insumos" on storage.objects;
drop policy if exists "staff delete insumos" on storage.objects;
create policy "staff upload insumos" on storage.objects for insert to authenticated
  with check (bucket_id = 'insumos' and public.fsc_can('admin'));
create policy "staff update insumos" on storage.objects for update to authenticated
  using (bucket_id = 'insumos' and public.fsc_can('admin'));
create policy "staff delete insumos" on storage.objects for delete to authenticated
  using (bucket_id = 'insumos' and public.fsc_can('admin'));

-- ---------- 3. Kardex: precio pagado en cada compra ----------
alter table public.movements add column if not exists paid_unit_cost numeric(12,4);
-- El costo de una compra es lo que se pagó; el de los demás movimientos, el costo promedio.
do $$ begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'movements' and column_name = 'cost'
                    and generation_expression ilike '%paid_unit_cost%') then
    alter table public.movements drop column if exists cost;
    alter table public.movements add column cost numeric(14,2)
      generated always as (round(abs(delta) * coalesce(paid_unit_cost, unit_cost), 2)) stored;
  end if;
end $$;
create index if not exists movements_branch_reason_idx on public.movements (branch_id, reason, created_at desc);

create or replace function public.log_supply_movement() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_delta numeric;
  v_reason text;
  v_note text;
  v_sale text;
  v_paid text;
begin
  v_delta := case when tg_op = 'INSERT' then new.quantity else new.quantity - old.quantity end;
  if v_delta = 0 then return new; end if;
  v_reason := coalesce(nullif(current_setting('fsc.reason', true), ''), 'ajuste');
  v_note := coalesce(nullif(current_setting('fsc.note', true), ''),
                     case when tg_op = 'INSERT' then 'Stock inicial' else 'Edición manual' end);
  v_sale := nullif(current_setting('fsc.sale_id', true), '');
  v_paid := nullif(current_setting('fsc.paid_cost', true), '');
  insert into public.movements
    (branch_id, supply_id, supply_code, supply_name, unit, delta, stock_after,
     reason, note, unit_cost, paid_unit_cost, sale_id, user_id, user_email)
  values
    (new.branch_id, new.id, new.code, new.name, new.unit, v_delta, new.quantity,
     v_reason, v_note, new.unit_cost, case when v_reason = 'compra' then v_paid::numeric end,
     v_sale::uuid, auth.uid(), auth.jwt() ->> 'email');
  return new;
end $$;

-- ---------- 4. Compra con costo promedio ponderado ----------
-- Interna (no se llama desde la app): la usan register_movement y la recepción de pedidos.
create or replace function public.fsc_apply_purchase(p_supply uuid, p_qty numeric, p_paid numeric, p_note text)
returns public.supplies
language plpgsql security definer set search_path = public as $$
declare
  s public.supplies;
  r public.supplies;
  v_cost numeric;
begin
  select * into s from public.supplies where id = p_supply for update;
  if not found then raise exception 'El insumo ya no existe.'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'La cantidad debe ser mayor que 0.'; end if;
  v_cost := s.unit_cost;
  if p_paid is not null and p_paid >= 0 then
    -- (stock actual × costo actual + compra × precio pagado) / stock total
    v_cost := case when s.quantity > 0 and s.unit_cost > 0
                   then round((s.quantity * s.unit_cost + p_qty * p_paid) / (s.quantity + p_qty), 4)
                   else p_paid end;
  end if;
  perform set_config('fsc.reason', 'compra', true);
  perform set_config('fsc.note', coalesce(nullif(trim(p_note), ''), 'Compra'), true);
  perform set_config('fsc.paid_cost', coalesce(p_paid, s.unit_cost)::text, true);
  update public.supplies set unit_cost = v_cost, quantity = quantity + p_qty where id = s.id returning * into r;
  perform set_config('fsc.paid_cost', '', true);
  return r;
end $$;

-- ---------- 5. Movimientos con control de rol ----------
create or replace function public.adjust_supply_quantity(p_id uuid, p_delta numeric)
returns setof public.supplies
language plpgsql security definer set search_path = public as $$
declare v_branch uuid;
begin
  select branch_id into v_branch from public.supplies where id = p_id;
  if v_branch is null then raise exception 'El insumo ya no existe.'; end if;
  perform public.fsc_require('encargado', v_branch);
  perform set_config('fsc.reason', 'ajuste', true);
  perform set_config('fsc.note', 'Botones + / -', true);
  return query
    update public.supplies set quantity = greatest(0, quantity + p_delta)
     where id = p_id returning *;
end $$;

create or replace function public.register_movement(
  p_supply_id uuid, p_reason text, p_quantity numeric,
  p_note text default '', p_unit_cost numeric default null)
returns setof public.supplies
language plpgsql security definer set search_path = public as $$
declare
  s public.supplies;
  r public.supplies;
  v_new numeric;
begin
  if p_quantity is null or p_quantity < 0 then raise exception 'La cantidad no es válida.'; end if;
  select * into s from public.supplies where id = p_supply_id for update;
  if not found then raise exception 'El insumo ya no existe.'; end if;
  perform public.fsc_require(case when p_reason = 'merma' then 'barista' else 'encargado' end, s.branch_id);

  if p_reason = 'compra' then
    -- (asignar a una variable: "select (f()).*" ejecutaría la compra una vez por columna)
    r := public.fsc_apply_purchase(s.id, p_quantity, p_unit_cost, p_note);
    return next r;
    return;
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
    case p_reason when 'merma' then 'Merma' else 'Conteo físico' end), true);
  return query update public.supplies set quantity = v_new where id = s.id returning *;
end $$;

create or replace function public.transfer_supply(
  p_supply_id uuid, p_to_branch uuid, p_quantity numeric, p_note text default '')
returns setof public.supplies
language plpgsql security definer set search_path = public as $$
declare
  s public.supplies;
  d public.supplies;
  v_from text;
  v_to text;
  v_in numeric;
  v_cost numeric;
  v_extra text := case when coalesce(p_note, '') <> '' then ' · ' || p_note else '' end;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'La cantidad debe ser mayor que 0.'; end if;
  select * into s from public.supplies where id = p_supply_id for update;
  if not found then raise exception 'El insumo ya no existe.'; end if;
  perform public.fsc_require('encargado', s.branch_id);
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
    if v_in is null or v_in <= 0 then
      raise exception 'No se puede convertir % a % (unidad del insumo en %).', s.unit, d.unit, v_to;
    end if;
    -- Costo promedio también en el destino (costo por unidad del destino).
    v_cost := case when s.unit_cost > 0 then s.unit_cost * p_quantity / v_in else d.unit_cost end;
    update public.supplies
       set unit_cost = case when d.quantity > 0 and d.unit_cost > 0
                            then round((d.quantity * d.unit_cost + v_in * v_cost) / (d.quantity + v_in), 4)
                            else round(v_cost, 4) end,
           quantity = quantity + v_in
     where id = d.id;
  else
    insert into public.supplies
      (branch_id, code, name, description, image_url, quantity, unit, category, supplier, unit_cost, min_stock, expires_at)
    values
      (p_to_branch, s.code, s.name, s.description, s.image_url, p_quantity, s.unit, s.category,
       s.supplier, s.unit_cost, s.min_stock, s.expires_at);
  end if;

  perform set_config('fsc.reason', '', true);
  perform set_config('fsc.note', '', true);
  return query select * from public.supplies where id = s.id;
end $$;

-- ---------- 6. Recetas con precio de venta ----------
alter table public.recipes add column if not exists price numeric(12,2) not null default 0;
alter table public.recipes drop constraint if exists recipes_price_check;
alter table public.recipes add constraint recipes_price_check check (price >= 0);

drop function if exists public.save_recipe(uuid, text, jsonb);
create or replace function public.save_recipe(p_id uuid, p_name text, p_items jsonb, p_price numeric default 0)
returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public.fsc_require('admin');
  if coalesce(trim(p_name), '') = '' then raise exception 'El nombre del producto es obligatorio.'; end if;
  if p_price is not null and p_price < 0 then raise exception 'El precio no puede ser negativo.'; end if;
  if p_id is null then
    insert into public.recipes (name, price) values (trim(p_name), coalesce(p_price, 0)) returning id into v_id;
  else
    update public.recipes set name = trim(p_name), price = coalesce(p_price, 0), updated_at = now()
     where id = p_id returning id into v_id;
    if v_id is null then raise exception 'La receta ya no existe.'; end if;
  end if;
  delete from public.recipe_items where recipe_id = v_id;
  insert into public.recipe_items (recipe_id, supply_code, quantity, unit)
    select v_id, upper(trim(x ->> 'supply_code')), (x ->> 'quantity')::numeric, x ->> 'unit'
      from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x;
  return v_id;
end $$;

-- ---------- 7. Ventas: guardan precio y costo del momento ----------
alter table public.sales add column if not exists unit_price numeric(12,2);
alter table public.sales add column if not exists unit_cost  numeric(12,4);

create or replace function public.register_sale(p_branch_id uuid, p_items jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  it jsonb;
  r public.recipes;
  ri public.recipe_items;
  s public.supplies;
  v_qty integer;
  v_need numeric;
  v_cost numeric;
  v_sale uuid;
  v_warn text[] := '{}';
  v_touched uuid[] := '{}';
  v_count integer := 0;
  v_revenue numeric := 0;
begin
  perform public.fsc_require('barista', p_branch_id);
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La venta está vacía.';
  end if;

  for it in select * from jsonb_array_elements(p_items) loop
    v_qty := (it ->> 'qty')::integer;
    if v_qty is null or v_qty <= 0 then continue; end if;
    select * into r from public.recipes where id = (it ->> 'recipe_id')::uuid;
    if not found then v_warn := array_append(v_warn, 'Una receta del ticket ya no existe.'::text); continue; end if;

    insert into public.sales (branch_id, recipe_id, recipe_name, quantity, unit_price, user_id, user_email)
      values (p_branch_id, r.id, r.name, v_qty, r.price, auth.uid(), auth.jwt() ->> 'email')
      returning id into v_sale;
    v_count := v_count + v_qty;
    v_revenue := v_revenue + v_qty * r.price;
    v_cost := 0;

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
      v_cost := v_cost + v_need * s.unit_cost;
      update public.supplies set quantity = greatest(0, quantity - v_need) where id = s.id;
      v_touched := array_append(v_touched, s.id);
    end loop;
    update public.sales set unit_cost = round(v_cost / v_qty, 4) where id = v_sale;
  end loop;

  perform set_config('fsc.reason', '', true);
  perform set_config('fsc.note', '', true);
  perform set_config('fsc.sale_id', '', true);

  return jsonb_build_object(
    'units', v_count,
    'revenue', round(v_revenue, 2),
    'warnings', to_jsonb(v_warn),
    'supplies', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
                   from public.supplies x where x.id = any(v_touched)));
end $$;

-- ---------- 8. Conteo físico guiado ----------
create table if not exists public.counts (
  id            uuid primary key default gen_random_uuid(),
  number        bigint generated always as identity,
  branch_id     uuid not null references public.branches(id) on delete cascade,
  items_counted integer not null default 0,
  items_changed integer not null default 0,
  diff_value    numeric(14,2) not null default 0,
  note          text not null default '',
  user_id       uuid,
  user_email    text,
  created_at    timestamptz not null default now()
);
create index if not exists counts_branch_time_idx on public.counts (branch_id, created_at desc);
alter table public.counts enable row level security;
drop policy if exists "role read counts" on public.counts;
create policy "role read counts" on public.counts for select to authenticated
  using (public.fsc_can('barista', branch_id));
revoke insert, update, delete, truncate on public.counts from anon, authenticated;

-- p_items: [{"supply_id": "...", "counted": 12.5}, ...] (solo los insumos contados)
create or replace function public.register_count(p_branch uuid, p_items jsonb, p_note text default '')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  it jsonb;
  s public.supplies;
  c public.counts;
  v_q numeric;
  v_counted integer := 0;
  v_changed integer := 0;
  v_diff numeric := 0;
  v_touched uuid[] := '{}';
begin
  perform public.fsc_require('encargado', p_branch);
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El conteo está vacío.';
  end if;
  insert into public.counts (branch_id, note, user_id, user_email)
    values (p_branch, coalesce(trim(p_note), ''), auth.uid(), auth.jwt() ->> 'email')
    returning * into c;
  perform set_config('fsc.reason', 'ajuste', true);
  perform set_config('fsc.note', 'Conteo físico #' || c.number, true);
  for it in select * from jsonb_array_elements(p_items) loop
    v_q := (it ->> 'counted')::numeric;
    if v_q is null or v_q < 0 then raise exception 'Hay una cantidad contada que no es válida.'; end if;
    select * into s from public.supplies
      where id = (it ->> 'supply_id')::uuid and branch_id = p_branch for update;
    if not found then continue; end if;
    v_counted := v_counted + 1;
    if v_q <> s.quantity then
      v_changed := v_changed + 1;
      v_diff := v_diff + (v_q - s.quantity) * s.unit_cost;
      update public.supplies set quantity = v_q where id = s.id;
      v_touched := array_append(v_touched, s.id);
    end if;
  end loop;
  update public.counts set items_counted = v_counted, items_changed = v_changed, diff_value = round(v_diff, 2)
   where id = c.id;
  perform set_config('fsc.reason', '', true);
  perform set_config('fsc.note', '', true);
  return jsonb_build_object(
    'number', c.number, 'counted', v_counted, 'changed', v_changed, 'diff_value', round(v_diff, 2),
    'supplies', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
                   from public.supplies x where x.id = any(v_touched)));
end $$;

-- ---------- 9. Pedidos a proveedores ----------
create table if not exists public.purchase_orders (
  id             uuid primary key default gen_random_uuid(),
  number         bigint generated always as identity,
  branch_id      uuid not null references public.branches(id) on delete cascade,
  supplier       text not null default '',
  status         text not null default 'pendiente'
                 check (status in ('pendiente','parcial','recibido','cancelado')),
  note           text not null default '',
  total_est      numeric(14,2) not null default 0,
  total_received numeric(14,2) not null default 0,
  created_by     text,
  created_at     timestamptz not null default now(),
  received_at    timestamptz,
  updated_at     timestamptz not null default now()
);
create index if not exists purchase_orders_branch_idx on public.purchase_orders (branch_id, created_at desc);

create table if not exists public.purchase_order_items (
  id             bigint generated always as identity primary key,
  order_id       uuid not null references public.purchase_orders(id) on delete cascade,
  supply_id      uuid references public.supplies(id) on delete set null,
  supply_code    text not null,
  supply_name    text not null,
  unit           text not null,
  qty_ordered    numeric(14,4) not null check (qty_ordered > 0),
  unit_cost_est  numeric(12,4) not null default 0,
  qty_received   numeric(14,4) not null default 0,
  unit_cost_paid numeric(12,4)
);
create index if not exists purchase_order_items_order_idx on public.purchase_order_items (order_id);

alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;
drop policy if exists "role read purchase_orders" on public.purchase_orders;
drop policy if exists "role read purchase_order_items" on public.purchase_order_items;
create policy "role read purchase_orders" on public.purchase_orders for select to authenticated
  using (public.fsc_can('encargado', branch_id));
create policy "role read purchase_order_items" on public.purchase_order_items for select to authenticated
  using (exists (select 1 from public.purchase_orders o
                  where o.id = order_id and public.fsc_can('encargado', o.branch_id)));
revoke insert, update, delete, truncate on public.purchase_orders, public.purchase_order_items from anon, authenticated;

-- p_items: [{"supply_id": "...", "qty": 10, "unit_cost": 180}, ...]
create or replace function public.create_purchase_order(p_branch uuid, p_supplier text, p_items jsonb, p_note text default '')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  it jsonb;
  s public.supplies;
  o public.purchase_orders;
  v_q numeric;
  v_cost numeric;
  v_total numeric := 0;
  v_n integer := 0;
begin
  perform public.fsc_require('encargado', p_branch);
  insert into public.purchase_orders (branch_id, supplier, note, created_by)
    values (p_branch, coalesce(trim(p_supplier), ''), coalesce(trim(p_note), ''), auth.jwt() ->> 'email')
    returning * into o;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_q := (it ->> 'qty')::numeric;
    if v_q is null or v_q <= 0 then continue; end if;
    select * into s from public.supplies where id = (it ->> 'supply_id')::uuid and branch_id = p_branch;
    if not found then continue; end if;
    v_cost := coalesce((it ->> 'unit_cost')::numeric, s.unit_cost);
    insert into public.purchase_order_items (order_id, supply_id, supply_code, supply_name, unit, qty_ordered, unit_cost_est)
      values (o.id, s.id, s.code, s.name, s.unit, v_q, v_cost);
    v_total := v_total + v_q * v_cost;
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then raise exception 'El pedido no tiene insumos.'; end if;
  update public.purchase_orders set total_est = round(v_total, 2) where id = o.id;
  return jsonb_build_object('id', o.id, 'number', o.number, 'total', round(v_total, 2));
end $$;

-- Recibir (total o parcial). p_items: [{"item_id": 1, "qty": 10, "unit_cost": 182}, ...]
-- Cada línea recibida entra al inventario como Compra (costo promedio ponderado).
create or replace function public.receive_purchase_order(p_order uuid, p_items jsonb, p_close boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  it jsonb;
  o public.purchase_orders;
  li public.purchase_order_items;
  r public.supplies;
  v_q numeric;
  v_cost numeric;
  v_total numeric := 0;
  v_status text;
  v_warn text[] := '{}';
  v_touched uuid[] := '{}';
begin
  select * into o from public.purchase_orders where id = p_order for update;
  if not found then raise exception 'El pedido ya no existe.'; end if;
  perform public.fsc_require('encargado', o.branch_id);
  if o.status in ('recibido', 'cancelado') then raise exception 'Este pedido ya está %.', o.status; end if;

  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    select * into li from public.purchase_order_items
      where id = (it ->> 'item_id')::bigint and order_id = o.id for update;
    if not found then continue; end if;
    v_q := coalesce((it ->> 'qty')::numeric, 0);
    if v_q < 0 then raise exception 'La cantidad recibida no es válida.'; end if;
    if v_q = 0 then continue; end if;
    if li.supply_id is null then
      v_warn := array_append(v_warn, format('%s ya no existe en el inventario: no se sumó.', li.supply_name));
      continue;
    end if;
    v_cost := coalesce((it ->> 'unit_cost')::numeric, li.unit_cost_est);
    r := public.fsc_apply_purchase(li.supply_id, v_q, v_cost,
           'Pedido #' || o.number || case when o.supplier <> '' then ' · ' || o.supplier else '' end);
    update public.purchase_order_items
       set qty_received = qty_received + v_q, unit_cost_paid = v_cost
     where id = li.id;
    v_total := v_total + v_q * v_cost;
    v_touched := array_append(v_touched, r.id);
  end loop;

  v_status := case when p_close or not exists (
                     select 1 from public.purchase_order_items
                      where order_id = o.id and qty_received < qty_ordered)
                   then 'recibido' else 'parcial' end;
  if v_status = 'parcial' and cardinality(v_touched) = 0 and o.status = 'pendiente' then
    v_status := 'pendiente';
  end if;
  update public.purchase_orders
     set status = v_status,
         total_received = total_received + round(v_total, 2),
         received_at = case when v_status = 'recibido' then now() else received_at end,
         updated_at = now()
   where id = o.id;
  perform set_config('fsc.reason', '', true);
  perform set_config('fsc.note', '', true);
  return jsonb_build_object(
    'number', o.number, 'status', v_status, 'total', round(v_total, 2), 'warnings', to_jsonb(v_warn),
    'supplies', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
                   from public.supplies x where x.id = any(v_touched)));
end $$;

create or replace function public.cancel_purchase_order(p_order uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare o public.purchase_orders;
begin
  select * into o from public.purchase_orders where id = p_order for update;
  if not found then raise exception 'El pedido ya no existe.'; end if;
  perform public.fsc_require('encargado', o.branch_id);
  if o.status not in ('pendiente', 'parcial') then raise exception 'Este pedido ya está %.', o.status; end if;
  update public.purchase_orders set status = 'cancelado', updated_at = now() where id = o.id;
end $$;

-- ---------- 10. Reportes ----------
-- Consumo por insumo en un periodo: ventas (teórico), merma, ajustes/conteos y compras.
create or replace function public.consumption_report(p_branch uuid, p_from timestamptz, p_to timestamptz)
returns table (
  supply_code text, supply_name text, unit text, unit_cost numeric,
  sold numeric, waste numeric, adjusted numeric, purchased numeric,
  sold_cost numeric, waste_cost numeric, adjusted_cost numeric, purchased_cost numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.fsc_require('encargado', p_branch);
  return query
    select m.supply_code,
           (array_agg(m.supply_name order by m.created_at desc))[1],
           (array_agg(m.unit order by m.created_at desc))[1],
           coalesce((select x.unit_cost from public.supplies x
                      where x.branch_id = p_branch and x.code = m.supply_code), 0)::numeric,
           coalesce(sum(-m.delta) filter (where m.reason = 'venta'), 0),
           coalesce(sum(-m.delta) filter (where m.reason = 'merma'), 0),
           coalesce(sum(m.delta) filter (where m.reason = 'ajuste' and m.note <> 'Stock inicial'), 0),
           coalesce(sum(m.delta) filter (where m.reason = 'compra'), 0),
           coalesce(sum(m.cost) filter (where m.reason = 'venta'), 0),
           coalesce(sum(m.cost) filter (where m.reason = 'merma'), 0),
           coalesce(sum(m.delta * m.unit_cost) filter (where m.reason = 'ajuste' and m.note <> 'Stock inicial'), 0),
           coalesce(sum(m.cost) filter (where m.reason = 'compra'), 0)
      from public.movements m
     where m.branch_id = p_branch and m.created_at >= p_from and m.created_at < p_to
     group by m.supply_code;
end $$;

-- Ventas y margen por producto del menú en un periodo (solo administradores).
create or replace function public.sales_report(p_branch uuid, p_from timestamptz, p_to timestamptz)
returns table (recipe_id uuid, recipe_name text, units bigint, revenue numeric, cost numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.fsc_require('admin', p_branch);
  return query
    select s.recipe_id, s.recipe_name, sum(s.quantity)::bigint,
           coalesce(sum(s.quantity * s.unit_price), 0)::numeric,
           coalesce(sum(coalesce(s.quantity * s.unit_cost,
                    (select sum(m.cost) from public.movements m where m.sale_id = s.id))), 0)::numeric
      from public.sales s
     where s.branch_id = p_branch and s.created_at >= p_from and s.created_at < p_to
     group by s.recipe_id, s.recipe_name;
end $$;

-- Datos para las gráficas: consumo por día/semana, merma por causa, por turno y top insumos.
create or replace function public.movement_stats(
  p_branch uuid, p_from timestamptz, p_to timestamptz,
  p_bucket text default 'week', p_tz text default 'America/Tegucigalpa')
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  perform public.fsc_require('encargado', p_branch);
  if p_bucket not in ('day', 'week') then p_bucket := 'week'; end if;
  with m as (
    select *, (created_at at time zone p_tz) as local_ts
      from public.movements
     where branch_id = p_branch and created_at >= p_from and created_at < p_to
  ), w as (
    select * from m where reason = 'merma'
  )
  select jsonb_build_object(
    'series', coalesce((
      select jsonb_agg(jsonb_build_object('period', period, 'venta', venta, 'merma', merma, 'compra', compra) order by period)
        from (select date_trunc(p_bucket, local_ts)::date as period,
                     round(coalesce(sum(cost) filter (where reason = 'venta'), 0), 2) as venta,
                     round(coalesce(sum(cost) filter (where reason = 'merma'), 0), 2) as merma,
                     round(coalesce(sum(cost) filter (where reason = 'compra'), 0), 2) as compra
                from m group by 1) t), '[]'::jsonb),
    'causes', coalesce((
      select jsonb_agg(jsonb_build_object('label', cause, 'cost', cost, 'count', n) order by cost desc)
        from (select case when split_part(note, ' · ', 1) in
                             ('Producto caducado','Derrame','Error de preparación','Dañado / roto')
                          then split_part(note, ' · ', 1) else 'Otro' end as cause,
                     round(sum(cost), 2) as cost, count(*) as n
                from w group by 1) t), '[]'::jsonb),
    'shifts', coalesce((
      select jsonb_agg(jsonb_build_object('label', shift, 'cost', cost, 'count', n) order by ord)
        from (select case when extract(hour from local_ts) < 12 then 'Mañana (antes de 12:00)'
                          when extract(hour from local_ts) < 17 then 'Tarde (12:00 a 17:00)'
                          else 'Noche (después de 17:00)' end as shift,
                     min(case when extract(hour from local_ts) < 12 then 1
                              when extract(hour from local_ts) < 17 then 2 else 3 end) as ord,
                     round(sum(cost), 2) as cost, count(*) as n
                from w group by 1) t), '[]'::jsonb),
    'top_waste', coalesce((
      select jsonb_agg(jsonb_build_object('label', supply_name, 'cost', cost, 'qty', qty, 'unit', unit) order by cost desc)
        from (select supply_name, unit, round(sum(cost), 2) as cost, sum(-delta) as qty
                from w group by supply_name, unit order by sum(cost) desc limit 5) t), '[]'::jsonb)
  ) into v;
  return v;
end $$;

-- ---------- 11. Alertas automáticas ----------
create table if not exists public.alert_settings (
  branch_id    uuid primary key references public.branches(id) on delete cascade,
  enabled      boolean not null default false,
  emails       text[] not null default '{}',
  send_hour    integer not null default 7 check (send_hour between 0 and 23),
  last_sent_on date,
  updated_at   timestamptz not null default now()
);
alter table public.alert_settings enable row level security;
drop policy if exists "admin all alert_settings" on public.alert_settings;
create policy "admin all alert_settings" on public.alert_settings for all to authenticated
  using (public.fsc_can('admin')) with check (public.fsc_can('admin'));
revoke all on public.alert_settings from anon;

-- Resumen de alertas de una sucursal (lo usan la app y la función de correo diario).
create or replace function public.alert_digest(p_branch uuid, p_tz text default 'America/Tegucigalpa')
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := (now() at time zone p_tz)::date;
  v_start timestamptz := ((v_today - 1)::timestamp at time zone p_tz);
  v_end   timestamptz := (v_today::timestamp at time zone p_tz);
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    perform public.fsc_require('encargado', p_branch);
  end if;
  return jsonb_build_object(
    'branch', (select name from public.branches where id = p_branch),
    'date', v_today,
    'out', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'code', code, 'unit', unit,
                       'quantity', quantity, 'min', min_stock, 'supplier', supplier) order by name)
                       from public.supplies where branch_id = p_branch and quantity <= 0), '[]'::jsonb),
    'low', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'code', code, 'unit', unit,
                       'quantity', quantity, 'min', min_stock, 'supplier', supplier) order by name)
                       from public.supplies where branch_id = p_branch and quantity > 0
                        and min_stock > 0 and quantity <= min_stock), '[]'::jsonb),
    'expired', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'code', code,
                       'expires_at', expires_at) order by expires_at)
                       from public.supplies where branch_id = p_branch and expires_at < v_today), '[]'::jsonb),
    'soon', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'code', code,
                       'expires_at', expires_at) order by expires_at)
                       from public.supplies where branch_id = p_branch
                        and expires_at between v_today and v_today + 5), '[]'::jsonb),
    'open_orders', (select count(*) from public.purchase_orders
                     where branch_id = p_branch and status in ('pendiente', 'parcial')),
    'yesterday', (select jsonb_build_object(
                     'venta', round(coalesce(sum(cost) filter (where reason = 'venta'), 0), 2),
                     'merma', round(coalesce(sum(cost) filter (where reason = 'merma'), 0), 2),
                     'compra', round(coalesce(sum(cost) filter (where reason = 'compra'), 0), 2))
                    from public.movements
                   where branch_id = p_branch and created_at >= v_start and created_at < v_end)
  );
end $$;

-- ---------- 12. Permisos de las funciones ----------
do $$
declare f text;
begin
  foreach f in array array[
    'public.my_staff()',
    'public.list_staff()',
    'public.set_staff(uuid, text, uuid[], text)',
    'public.adjust_supply_quantity(uuid, numeric)',
    'public.register_movement(uuid, text, numeric, text, numeric)',
    'public.transfer_supply(uuid, uuid, numeric, text)',
    'public.save_recipe(uuid, text, jsonb, numeric)',
    'public.register_sale(uuid, jsonb)',
    'public.register_count(uuid, jsonb, text)',
    'public.create_purchase_order(uuid, text, jsonb, text)',
    'public.receive_purchase_order(uuid, jsonb, boolean)',
    'public.cancel_purchase_order(uuid)',
    'public.consumption_report(uuid, timestamptz, timestamptz)',
    'public.sales_report(uuid, timestamptz, timestamptz)',
    'public.movement_stats(uuid, timestamptz, timestamptz, text, text)',
    'public.alert_digest(uuid, text)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function public.fsc_apply_purchase(uuid, numeric, numeric, text) from public, anon, authenticated;
do $$ begin
  grant execute on function public.alert_digest(uuid, text) to service_role;
exception when undefined_object then null; end $$;

-- Tiempo real también para pedidos (los ve el resto del equipo al instante).
do $$ begin
  alter publication supabase_realtime add table public.purchase_orders;
exception when duplicate_object then null; end $$;

-- ##### Incluye migración 005 (borrar historial) #####
create table if not exists public.history_purges (
  id          bigint generated always as identity primary key,
  branch_id   uuid references public.branches(id) on delete cascade,
  date_from   timestamptz,
  date_to     timestamptz,
  movements   integer not null default 0,
  sales       integer not null default 0,
  counts      integer not null default 0,
  user_id     uuid,
  user_email  text,
  created_at  timestamptz not null default now()
);
alter table public.history_purges enable row level security;
drop policy if exists "purges read admin" on public.history_purges;
create policy "purges read admin" on public.history_purges
  for select to authenticated using (public.fsc_can('admin', branch_id));
revoke insert, update, delete on public.history_purges from anon, authenticated;
grant select on public.history_purges to authenticated;

-- p_dry = true solo cuenta lo que se borraría (para mostrarlo antes de confirmar).
create or replace function public.purge_history(
  p_branch uuid, p_from timestamptz, p_to timestamptz, p_dry boolean default false
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_mov int; v_sales int; v_counts int;
  v_from timestamptz := coalesce(p_from, '-infinity'::timestamptz);
  v_to   timestamptz := coalesce(p_to, 'infinity'::timestamptz);
begin
  perform public.fsc_require('admin', p_branch);
  if p_branch is null then raise exception 'Elige una sucursal.'; end if;
  if v_from >= v_to then raise exception 'El rango de fechas no es válido.'; end if;

  select count(*) into v_mov from public.movements
   where branch_id = p_branch and created_at >= v_from and created_at < v_to;
  select count(*) into v_sales from public.sales
   where branch_id = p_branch and created_at >= v_from and created_at < v_to;
  select count(*) into v_counts from public.counts
   where branch_id = p_branch and created_at >= v_from and created_at < v_to;

  if not p_dry and (v_mov + v_sales + v_counts) > 0 then
    delete from public.movements where branch_id = p_branch and created_at >= v_from and created_at < v_to;
    delete from public.sales     where branch_id = p_branch and created_at >= v_from and created_at < v_to;
    delete from public.counts    where branch_id = p_branch and created_at >= v_from and created_at < v_to;
    insert into public.history_purges (branch_id, date_from, date_to, movements, sales, counts, user_id, user_email)
    values (p_branch, p_from, p_to, v_mov, v_sales, v_counts, auth.uid(), auth.jwt() ->> 'email');
  end if;

  return jsonb_build_object('movements', v_mov, 'sales', v_sales, 'counts', v_counts, 'dry', p_dry);
end $$;

revoke all on function public.purge_history(uuid, timestamptz, timestamptz, boolean) from public, anon;
grant execute on function public.purge_history(uuid, timestamptz, timestamptz, boolean) to authenticated;
