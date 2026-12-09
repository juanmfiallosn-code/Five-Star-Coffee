// Configuración de entorno.
// Los valores vienen de `env.js` (generado a partir de las variables de entorno
// SUPABASE_URL y SUPABASE_ANON_KEY con `scripts/generate-env.sh`). Ese archivo
// define `window.__ENV__` y no se versiona en git.
const env = window.__ENV__ || {};

export const SUPABASE_URL = (env.SUPABASE_URL || '').trim();
export const SUPABASE_ANON_KEY = (env.SUPABASE_ANON_KEY || '').trim();

/** Bucket de Supabase Storage donde se guardan las fotos de los insumos. */
export const STORAGE_BUCKET = env.SUPABASE_STORAGE_BUCKET || 'insumos';

export const isConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

/** Unidades de medida disponibles (deben coincidir con el CHECK de la tabla). */
export const UNITS = {
  lb:       { label: 'Libras (lb)',  one: 'libra',  many: 'libras',   step: 0.5 },
  kg:       { label: 'Kilos (kg)',   one: 'kilo',   many: 'kilos',    step: 0.5 },
  bolsas:   { label: 'Bolsas',       one: 'bolsa',  many: 'bolsas',   step: 1 },
  galones:  { label: 'Galones',      one: 'galón',  many: 'galones',  step: 0.5 },
  litros:   { label: 'Litros',       one: 'litro',  many: 'litros',   step: 0.5 },
  cajas:    { label: 'Cajas',        one: 'caja',   many: 'cajas',    step: 1 },
  unidades: { label: 'Unidades',     one: 'unidad', many: 'unidades', step: 1 },
};
