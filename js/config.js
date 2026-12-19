// Configuración de entorno.
// Los valores vienen de `env.js`, que define `window.__ENV__` (ver README).
const env = window.__ENV__ || {};

export const SUPABASE_URL = (env.SUPABASE_URL || '').trim();
export const SUPABASE_ANON_KEY = (env.SUPABASE_ANON_KEY || '').trim();

/** Bucket de Supabase Storage donde se guardan las fotos de los insumos. */
export const STORAGE_BUCKET = env.SUPABASE_STORAGE_BUCKET || 'insumos';

export const isConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

/** Días de anticipación para la alerta “Próximo a vencer”. */
export const EXPIRY_WARN_DAYS = 5;

/** La lista de compras sugiere reponer hasta (stock mínimo × este factor). */
export const REORDER_FACTOR = 2;

/**
 * Unidades de medida (deben coincidir con el CHECK de la tabla).
 * dim/factor permiten convertir: masa en gramos, volumen en mililitros.
 * Bolsas, cajas y unidades no se convierten entre sí.
 */
export const UNITS = {
  lb:       { label: 'Libras (lb)',      short: 'lb',  one: 'libra',    many: 'libras',    step: 0.5, dim: 'masa',    factor: 453.59237 },
  kg:       { label: 'Kilos (kg)',       short: 'kg',  one: 'kilo',     many: 'kilos',     step: 0.5, dim: 'masa',    factor: 1000 },
  g:        { label: 'Gramos (g)',       short: 'g',   one: 'gramo',    many: 'gramos',    step: 100, dim: 'masa',    factor: 1 },
  oz:       { label: 'Onzas (oz)',       short: 'oz',  one: 'onza',     many: 'onzas',     step: 1,   dim: 'masa',    factor: 28.349523125 },
  galones:  { label: 'Galones',          short: 'gal', one: 'galón',    many: 'galones',   step: 0.5, dim: 'volumen', factor: 3785.411784 },
  litros:   { label: 'Litros',           short: 'L',   one: 'litro',    many: 'litros',    step: 0.5, dim: 'volumen', factor: 1000 },
  ml:       { label: 'Mililitros (ml)',  short: 'ml',  one: 'mililitro', many: 'mililitros', step: 100, dim: 'volumen', factor: 1 },
  bolsas:   { label: 'Bolsas',           short: 'bolsas',   one: 'bolsa',  many: 'bolsas',   step: 1, dim: 'bolsas',   factor: 1 },
  cajas:    { label: 'Cajas',            short: 'cajas',    one: 'caja',   many: 'cajas',    step: 1, dim: 'cajas',    factor: 1 },
  unidades: { label: 'Unidades',         short: 'unid.',    one: 'unidad', many: 'unidades', step: 1, dim: 'unidades', factor: 1 },
};

/** Categorías de insumos (deben coincidir con el CHECK de la tabla). */
export const CATEGORIES = {
  cafe_grano:  'Café en grano',
  cafe_molido: 'Café molido',
  lacteos:     'Lácteos',
  jarabes:     'Jarabes',
  vasos_tapas: 'Vasos y tapas',
  panaderia:   'Panadería',
  limpieza:    'Limpieza',
  otros:       'Otros',
};

/** Motivos del kardex. */
export const REASONS = {
  venta:    'Venta',
  compra:   'Compra',
  merma:    'Merma',
  traslado: 'Traslado',
  ajuste:   'Ajuste',
};

/** Causas sugeridas al registrar una merma. */
export const WASTE_CAUSES = ['Producto caducado', 'Derrame', 'Error de preparación', 'Dañado / roto', 'Otro'];

/** Roles del equipo (de menor a mayor permiso). */
export const ROLES = {
  barista:   { label: 'Barista',       rank: 1, desc: 'Ve el inventario de sus sucursales y registra ventas y mermas.' },
  encargado: { label: 'Encargado',     rank: 2, desc: 'Además: compras, pedidos, traslados, ajustes, conteos y reportes de consumo.' },
  admin:     { label: 'Administrador', rank: 3, desc: 'Todo: insumos, costos, recetas y precios, márgenes, sucursales, equipo y alertas.' },
};

/**
 * Food cost (costo de insumos ÷ precio de venta):
 * hasta FOOD_COST_GOOD % = verde · hasta FOOD_COST_WARN % = ámbar · más = rojo.
 */
export const FOOD_COST_GOOD = 30;
export const FOOD_COST_WARN = 38;

/** Diferencia entre consumo real y teórico: hasta 5 % verde · hasta 15 % ámbar · más = rojo. */
export const VARIANCE_GOOD = 5;
export const VARIANCE_WARN = 15;
