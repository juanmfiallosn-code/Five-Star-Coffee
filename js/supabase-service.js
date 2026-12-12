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
  'id, branch_id, code, name, description, image_url, quantity, unit, category, supplier, ' +
  'unit_cost, min_stock, expires_at, updated_at';

/** Convierte errores de Supabase/PostgREST en mensajes claros para el personal. */
function fail(error, fallback, overrides = {}) {
  if (!error) return;
  const msg = {
    '23505': 'Ya existe un insumo con ese código en esta sucursal.',
    '23514': 'Algún valor no es válido (revisa la cantidad y la unidad).',
    '42501': 'No tienes permisos para realizar esta acción.',
    // Mensajes escritos para el personal desde las funciones SQL (RAISE EXCEPTION).
    P0001: error.message,
    PGRST202: 'Falta actualizar la base de datos: ejecuta supabase/migrations/003_control_operativo.sql.',
    '42703': 'Falta actualizar la base de datos: ejecuta supabase/migrations/003_control_operativo.sql.',
    '42P01': 'Falta actualizar la base de datos: ejecuta supabase/migrations/003_control_operativo.sql.',
    PGRST205: 'Falta actualizar la base de datos: ejecuta supabase/migrations/003_control_operativo.sql.',
    PGRST301: 'Tu sesión expiró. Vuelve a iniciar sesión.',
    ...overrides,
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
  if (imageUrl) await removeImageIfUnused(imageUrl).catch(() => {});
}

/* ---------------------------------------------------------
   Movimientos de stock (todos quedan en el kardex automáticamente)
   --------------------------------------------------------- */
const first = (data) => (Array.isArray(data) ? data[0] : data);

/**
 * Compra (+), Merma (−) o Ajuste por conteo (fija el stock contado).
 * @param {{supplyId:string, reason:'compra'|'merma'|'ajuste', quantity:number, note?:string, unitCost?:number|null}} m
 */
export async function registerMovement({ supplyId, reason, quantity, note = '', unitCost = null }) {
  const { data, error } = await supabase.rpc('register_movement', {
    p_supply_id: supplyId, p_reason: reason, p_quantity: quantity, p_note: note, p_unit_cost: unitCost,
  });
  fail(error, 'No se pudo registrar el movimiento');
  return first(data);
}

/** Traslado entre sucursales: descuenta aquí y suma en destino (lo crea si no existe). */
export async function transferSupply({ supplyId, toBranchId, quantity, note = '' }) {
  const { data, error } = await supabase.rpc('transfer_supply', {
    p_supply_id: supplyId, p_to_branch: toBranchId, p_quantity: quantity, p_note: note,
  });
  fail(error, 'No se pudo registrar el traslado');
  return first(data);
}

/** SELECT del kardex de una sucursal entre dos fechas (ISO), opcionalmente por motivo. */
export async function listMovements(branchId, { from, to, reason, limit = 2000 } = {}) {
  let q = supabase
    .from('movements')
    .select('id, created_at, user_email, supply_id, supply_code, supply_name, unit, delta, stock_after, reason, note, unit_cost, cost')
    .eq('branch_id', branchId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (from) q = q.gte('created_at', from);
  if (to) q = q.lt('created_at', to);
  if (reason) q = q.eq('reason', reason);
  const { data, error } = await q;
  fail(error, 'No se pudo cargar el historial');
  return data;
}

/* ---------------------------------------------------------
   Recetas (escandallo) y ventas
   --------------------------------------------------------- */
export async function listRecipes() {
  const { data, error } = await supabase
    .from('recipes')
    .select('id, name, recipe_items(supply_code, quantity, unit)')
    .order('name');
  fail(error, 'No se pudieron cargar las recetas');
  return data.map((r) => ({ ...r, items: r.recipe_items || [] }));
}

/** Crea o actualiza una receta con sus ingredientes (transacción en el servidor). */
export async function saveRecipe(id, name, items) {
  const { data, error } = await supabase.rpc('save_recipe', { p_id: id, p_name: name, p_items: items });
  fail(error, 'No se pudo guardar la receta', { '23505': 'Ya existe una receta con ese nombre.' });
  return data;
}

export async function deleteRecipe(id) {
  const { error } = await supabase.from('recipes').delete().eq('id', id);
  fail(error, 'No se pudo eliminar la receta');
}

/**
 * Registra una venta y descuenta los insumos de cada receta.
 * @param {string} branchId
 * @param {{recipe_id:string, qty:number}[]} items
 * @returns {Promise<{units:number, warnings:string[], supplies:object[]}>}
 */
export async function registerSale(branchId, items) {
  const { data, error } = await supabase.rpc('register_sale', { p_branch_id: branchId, p_items: items });
  fail(error, 'No se pudo registrar la venta');
  return data;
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

/** Borra la foto solo si ningún insumo la sigue usando (los traslados copian la foto). */
export async function removeImageIfUnused(publicUrl) {
  const { count, error } = await supabase
    .from('supplies')
    .select('id', { count: 'exact', head: true })
    .eq('image_url', publicUrl);
  if (error || count > 0) return;
  await removeSupplyImage(publicUrl);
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
