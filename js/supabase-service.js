// =========================================================
// Capa de datos: toda la comunicación con Supabase vive aquí.
// La UI (app.js) nunca llama a `supabase` directamente.
// =========================================================
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, STORAGE_BUCKET, isConfigured } from './config.js';

export const supabase = isConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true },
    })
  : null;

const SUPPLY_COLUMNS =
  'id, branch_id, code, name, description, image_url, quantity, unit, out_of_stock, updated_at';

/** Convierte errores de Supabase/PostgREST en mensajes claros para el personal. */
function fail(error, fallback) {
  if (!error) return;
  const msg = {
    '23505': 'Ya existe un insumo con ese código en esta sucursal.',
    '23514': 'Algún valor no es válido (revisa la cantidad y la unidad).',
    '42501': 'No tienes permisos para realizar esta acción.',
    PGRST301: 'Tu sesión expiró. Vuelve a iniciar sesión.',
  }[error.code];
  const err = new Error(msg || `${fallback}${error.message ? `: ${error.message}` : ''}`);
  err.cause = error;
  throw err;
}

/* ---------------------------------------------------------
   Autenticación (Supabase Auth)
   --------------------------------------------------------- */
export async function getSession() {
  const { data, error } = await supabase.auth.getSession();
  fail(error, 'No se pudo validar la sesión');
  return data.session;
}

/** Ejecuta `callback(session)` cada vez que cambia el estado de la sesión. */
export function onAuthChange(callback) {
  const { data } = supabase.auth.onAuthStateChange((_event, session) => callback(session));
  return () => data.subscription.unsubscribe();
}

export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error('Correo o contraseña incorrectos.');
  return data.session;
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  fail(error, 'No se pudo cerrar la sesión');
}

/* ---------------------------------------------------------
   Sucursales
   --------------------------------------------------------- */
export async function listBranches() {
  const { data, error } = await supabase.from('branches').select('id, name').order('name');
  fail(error, 'No se pudieron cargar las sucursales');
  return data;
}

export async function createBranch(name) {
  const { data, error } = await supabase.from('branches').insert({ name }).select('id, name').single();
  fail(error, 'No se pudo crear la sucursal');
  return data;
}

/**
 * DELETE de sucursal: borra la sucursal, todos sus insumos (ON DELETE CASCADE)
 * y las fotos de esos insumos en Storage.
 */
export async function deleteBranch(id) {
  const { data, error } = await supabase.from('branches').delete().eq('id', id).select('id');
  fail(error, 'No se pudo eliminar la sucursal');
  // Con RLS, un DELETE sin permiso no da error: simplemente no borra nada.
  if (!data?.length) {
    throw new Error('No se pudo eliminar la sucursal: falta el permiso de borrado en Supabase (ejecuta supabase/migrations/002_eliminar_sucursal.sql).');
  }
  // Limpieza de fotos (carpeta <branchId>/ del bucket). Si falla, la sucursal ya se borró.
  try {
    const { data: files } = await supabase.storage.from(STORAGE_BUCKET).list(id, { limit: 1000 });
    if (files?.length) await supabase.storage.from(STORAGE_BUCKET).remove(files.map((f) => `${id}/${f.name}`));
  } catch { /* sin fotos o sin permiso: no bloquea */ }
}

/* ---------------------------------------------------------
   Insumos: SELECT / INSERT / UPDATE / DELETE
   --------------------------------------------------------- */
/** SELECT: insumos de una sucursal, ordenados por nombre. */
export async function listSupplies(branchId) {
  const { data, error } = await supabase
    .from('supplies')
    .select(SUPPLY_COLUMNS)
    .eq('branch_id', branchId)
    .order('name');
  fail(error, 'No se pudo cargar el inventario');
  return data;
}

/** INSERT: crea un insumo y devuelve la fila creada. */
export async function createSupply(supply) {
  const { data, error } = await supabase.from('supplies').insert(supply).select(SUPPLY_COLUMNS).single();
  fail(error, 'No se pudo crear el insumo');
  return data;
}

/** UPDATE: aplica cambios parciales a un insumo y devuelve la fila actualizada. */
export async function updateSupply(id, changes) {
  const { data, error } = await supabase
    .from('supplies')
    .update(changes)
    .eq('id', id)
    .select(SUPPLY_COLUMNS)
    .single();
  fail(error, 'No se pudo actualizar el insumo');
  return data;
}

/** DELETE: elimina un insumo (y su foto en Storage, si tiene). */
export async function deleteSupply(id, imageUrl) {
  const { error } = await supabase.from('supplies').delete().eq('id', id);
  fail(error, 'No se pudo eliminar el insumo');
  if (imageUrl) await removeSupplyImage(imageUrl).catch(() => {});
}

/**
 * Suma/resta stock de forma atómica en el servidor (función SQL
 * `adjust_supply_quantity`), para que dos empleados tocando + / - a la vez
 * no se pisen los cambios. Nunca baja de 0.
 */
export async function adjustQuantity(id, delta) {
  const { data, error } = await supabase.rpc('adjust_supply_quantity', { p_id: id, p_delta: delta });
  fail(error, 'No se pudo actualizar el stock');
  return Array.isArray(data) ? data[0] : data;
}

/** Tiempo real: avisa de cambios hechos por otros dispositivos en la sucursal. */
export function subscribeToSupplies(branchId, callback) {
  const channel = supabase
    // Nombre único: supabase.channel() reutiliza un canal con el mismo nombre,
    // y agregarle callbacks después de subscribe() lanza un error.
    .channel(`supplies-${branchId}-${crypto.randomUUID()}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'supplies', filter: `branch_id=eq.${branchId}` },
      (payload) => callback(payload.eventType, payload.new, payload.old),
    )
    .subscribe();
  return () => supabase.removeChannel(channel);
}

/* ---------------------------------------------------------
   Imágenes (Supabase Storage)
   --------------------------------------------------------- */
/** Sube la foto de un insumo y devuelve su URL pública. */
export async function uploadSupplyImage(file, branchId) {
  const ext = (file.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
  const path = `${branchId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false });
  fail(error, 'No se pudo subir la imagen');
  return supabase.storage.from(STORAGE_BUCKET).getPublicUrl(path).data.publicUrl;
}

/** Borra una foto del bucket a partir de su URL pública. */
export async function removeSupplyImage(publicUrl) {
  const marker = `/object/public/${STORAGE_BUCKET}/`;
  const i = publicUrl.indexOf(marker);
  if (i < 0) return;
  const path = decodeURIComponent(publicUrl.slice(i + marker.length).split('?')[0]);
  const { error } = await supabase.storage.from(STORAGE_BUCKET).remove([path]);
  fail(error, 'No se pudo borrar la imagen');
}
