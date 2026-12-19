// Estado compartido y reglas de negocio (estado de stock, vencimientos, costos).
import { UNITS, CATEGORIES, EXPIRY_WARN_DAYS, REORDER_FACTOR, ROLES, FOOD_COST_GOOD, FOOD_COST_WARN } from './config.js';
import { round, fmt } from './ui.js';

export const state = {
  session: null,
  staff: null,    // { role, branches, name } del usuario actual
  branches: [],
  branchId: null,
  items: [],      // insumos de la sucursal actual
  recipes: [],    // recetas (globales; los ingredientes se buscan por código en cada sucursal)
  view: 'inventory',
};

/* ---------- Bus de eventos: las vistas se redibujan al cambiar los datos ---------- */
const bus = new EventTarget();
/** emit('item', id) → cambió un insumo · emit('items') → cambió la lista · emit('recipes') */
export const emit = (type, id = null) => bus.dispatchEvent(new CustomEvent('change', { detail: { type, id } }));
export const onChange = (fn) => bus.addEventListener('change', (e) => fn(e.detail));

/* ---------- Roles ---------- */
/** ¿El usuario actual tiene al menos este rol? ('barista' | 'encargado' | 'admin') */
export const can = (min) => (ROLES[state.staff?.role]?.rank || 0) >= ROLES[min].rank;
export const roleLabel = (r) => ROLES[r]?.label || 'Sin acceso';

export const findItem = (id) => state.items.find((i) => i.id === id);
export const findByCode = (code) => state.items.find((i) => i.code === String(code || '').toUpperCase());
export const branchName = (id = state.branchId) => state.branches.find((b) => b.id === id)?.name || '';
export const categoryLabel = (c) => CATEGORIES[c] || CATEGORIES.otros;

/** Aplica una fila devuelta por el servidor al estado local. */
export function upsertItem(row) {
  if (!row || row.branch_id !== state.branchId) return;
  const i = findItem(row.id);
  if (i) Object.assign(i, row);
  else {
    state.items.push(row);
    state.items.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }
}

/* ---------- Unidades ---------- */
export const unitOf = (unit) => UNITS[unit] || UNITS.unidades;
export const unitLabel = (unit, qty) => (Number(qty) === 1 ? unitOf(unit).one : unitOf(unit).many);
export const qtyText = (qty, unit) => `${fmt(qty)} ${unitLabel(unit, qty)}`;

/** Convierte una cantidad entre unidades de la misma dimensión (masa / volumen). null si no se puede. */
export function convertQty(q, from, to) {
  if (from === to) return q;
  const a = UNITS[from];
  const b = UNITS[to];
  if (!a || !b || a.dim !== b.dim) return null;
  return (q * a.factor) / b.factor;
}

/** Unidades a las que se puede expresar una cantidad de este insumo (para recetas). */
export function compatibleUnits(unit) {
  const dim = unitOf(unit).dim;
  return Object.entries(UNITS).filter(([, u]) => u.dim === dim).map(([k]) => k);
}

/* ---------- Estado de stock y vencimiento ---------- */
/** 'out' agotado · 'low' stock bajo (≤ mínimo) · 'ok' óptimo */
export function stockStatus(i) {
  const q = Number(i.quantity);
  if (q <= 0) return 'out';
  if (Number(i.min_stock) > 0 && q <= Number(i.min_stock)) return 'low';
  return 'ok';
}

/** Días hasta el vencimiento (negativo = vencido), o null si no tiene fecha. */
export function daysToExpiry(i) {
  if (!i.expires_at) return null;
  const [y, m, d] = i.expires_at.slice(0, 10).split('-').map(Number);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - today) / 86400000);
}

/** null · 'soon' (vence en ≤ EXPIRY_WARN_DAYS días) · 'expired' */
export function expiryStatus(i) {
  const days = daysToExpiry(i);
  if (days == null) return null;
  if (days < 0) return 'expired';
  return days <= EXPIRY_WARN_DAYS ? 'soon' : null;
}

export function expiryText(i) {
  const days = daysToExpiry(i);
  if (days == null) return '';
  if (days < -1) return `Vencido hace ${-days} días`;
  if (days === -1) return 'Venció ayer';
  if (days === 0) return 'Vence hoy';
  if (days === 1) return 'Vence mañana';
  return `Vence en ${days} días`;
}

export const STOCK_LABEL = { ok: 'Óptimo', low: 'Stock bajo', out: 'Agotado' };

export const itemValue = (i) => Number(i.quantity) * Number(i.unit_cost || 0);

export function summary(items = state.items) {
  const s = { value: 0, ok: 0, low: 0, out: 0, soon: 0, expired: 0 };
  for (const i of items) {
    s.value += itemValue(i);
    s[stockStatus(i)]++;
    const x = expiryStatus(i);
    if (x) s[x]++;
  }
  return s;
}

/* ---------- Compras sugeridas ---------- */
/** Cantidad sugerida para volver a (mínimo × REORDER_FACTOR), redondeada al paso de la unidad. */
export function suggestedOrder(i) {
  const step = unitOf(i.unit).step;
  const min = Number(i.min_stock) || 0;
  const target = Math.max(min * REORDER_FACTOR, min + step, step);
  const need = Math.max(target - Number(i.quantity), step);
  return round(Math.ceil(round(need / step)) * step);
}

/* ---------- Recetas ---------- */
/** Costo de preparar una unidad y cuántas se pueden preparar con el stock de esta sucursal. */
export function recipeStats(recipe) {
  let cost = 0;
  let canMake = Infinity;
  const problems = [];
  for (const ing of recipe.items) {
    const s = findByCode(ing.supply_code);
    if (!s) { problems.push(`${ing.supply_code} no existe en esta sucursal`); canMake = 0; continue; }
    const need = convertQty(Number(ing.quantity), ing.unit, s.unit);
    if (need == null) { problems.push(`${s.name}: unidad incompatible`); continue; }
    cost += need * Number(s.unit_cost || 0);
    canMake = Math.min(canMake, need > 0 ? Math.floor(round(Number(s.quantity) / need)) : Infinity);
  }
  if (!recipe.items.length) canMake = 0;
  return { cost, canMake: canMake === Infinity ? 0 : canMake, problems };
}

/** Food cost % de una receta (costo ÷ precio). null si no tiene precio. */
export function foodCost(cost, price) {
  return Number(price) > 0 ? (cost / Number(price)) * 100 : null;
}
/** 'ok' | 'warn' | 'bad' | null según la meta de food cost. */
export function foodCostStatus(pct) {
  if (pct == null) return null;
  return pct <= FOOD_COST_GOOD ? 'ok' : pct <= FOOD_COST_WARN ? 'warn' : 'bad';
}
