-- Permite al personal con sesión iniciada eliminar sucursales.
-- Al borrar una sucursal se borran también sus insumos (ON DELETE CASCADE).
-- Ejecutar una vez en Supabase → SQL Editor.
drop policy if exists "staff delete branches" on public.branches;
create policy "staff delete branches" on public.branches
  for delete to authenticated using (true);

-- Permite listar las fotos del bucket para borrarlas junto con la sucursal.
drop policy if exists "staff read insumos" on storage.objects;
create policy "staff read insumos" on storage.objects for select to authenticated
  using (bucket_id = 'insumos');
