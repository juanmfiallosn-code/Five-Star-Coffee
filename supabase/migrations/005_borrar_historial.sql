-- =========================================================
-- Five Star Coffee · Migración 005: borrar historial por periodo
-- Requiere la 004. Se puede ejecutar más de una vez.
--
-- Solo el administrador puede borrar movimientos, ventas y conteos
-- de una sucursal en un rango de fechas. El stock actual NO cambia:
-- solo desaparece el registro (y con él, los reportes de ese periodo).
-- Cada borrado queda anotado en history_purges (quién, cuándo, qué).
-- =========================================================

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
