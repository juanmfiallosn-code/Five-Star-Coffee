// Vista de ventas y recetas (escandallo).
import { UNITS } from './config.js';
import * as api from './supabase-service.js';
import { $, el, button, norm, fmt, money, parseNum, setOptions, toast, wireDialog } from './ui.js';
import { state, emit, onChange, upsertItem, findByCode, unitOf, compatibleUnits, convertQty, recipeStats } from './state.js';
import { flushAll } from './inventory.js';

const ticket = new Map(); // recipe_id -> cantidad
const recDlg = $('#rec-dlg');
const closeRecipe = wireDialog(recDlg);
let editing = null;

export async function loadRecipes() {
  try {
    state.recipes = await api.listRecipes();
  } catch (e) {
    state.recipes = [];
    toast(e.message, 'error');
  }
  emit('recipes');
}

/* =========================================================
   Render
   ========================================================= */
export function renderSales() {
  renderTiles();
  renderTicket();
  renderRecipes();
}

function availabilityClass(can) {
  return can <= 0 ? 'bad' : can < 10 ? 'warn' : '';
}

function renderTiles() {
  const box = $('#tiles');
  box.textContent = '';
  const q = norm($('#tile-q').value.trim());
  const list = state.recipes.filter((r) => !q || norm(r.name).includes(q));
  if (!state.recipes.length) {
    box.appendChild(el('div', 'empty', 'Aún no hay recetas. Crea la primera en “+ Nueva receta”.'));
    return;
  }
  if (!list.length) {
    box.appendChild(el('div', 'empty', 'No hay productos con ese nombre.'));
    return;
  }
  for (const r of list) {
    const { cost, canMake } = recipeStats(r);
    const t = button('', `tile ${availabilityClass(canMake)}`, () => addToTicket(r.id));
    t.appendChild(el('strong', null, r.name));
    t.appendChild(el('span', null, `Costo: ${money(cost)}`));
    t.appendChild(el('span', 'can', canMake > 0 ? `Alcanza para ${canMake}` : 'Sin stock suficiente'));
    if (ticket.get(r.id)) t.appendChild(el('span', 'count-pill', `× ${ticket.get(r.id)} en ticket`));
    box.appendChild(t);
  }
}

function renderTicket() {
  const box = $('#ticket');
  box.textContent = '';
  let units = 0;
  let cost = 0;
  for (const [id, qty] of ticket) {
    const r = state.recipes.find((x) => x.id === id);
    if (!r) { ticket.delete(id); continue; }
    units += qty;
    const c = recipeStats(r).cost * qty;
    cost += c;
    const line = el('div', 't-line');
    const info = el('div');
    info.append(el('strong', null, r.name), el('small', null, `Costo insumos: ${money(c)}`));
    const ctr = el('div', 't-qty');
    ctr.append(
      button('−', null, () => setTicket(id, qty - 1), { 'aria-label': `Quitar un ${r.name}` }),
      el('span', null, String(qty)),
      button('+', null, () => setTicket(id, qty + 1), { 'aria-label': `Agregar un ${r.name}` }),
    );
    line.append(info, ctr);
    box.appendChild(line);
  }
  if (!units) box.appendChild(el('p', 'muted', 'El ticket está vacío.'));
  $('#ticket-total').textContent = units ? `${units} producto${units > 1 ? 's' : ''} · costo de insumos ${money(cost)}` : '';
  $('#sale-btn').disabled = !units || !state.branchId;
}

function renderRecipes() {
  const box = $('#recipe-list');
  box.textContent = '';
  if (!state.recipes.length) {
    box.appendChild(el('div', 'empty', 'Ejemplo: “Latte 12 oz” = 18 g de café en grano + 200 ml de leche + 1 vaso.'));
    return;
  }
  for (const r of state.recipes) {
    const { cost, canMake, problems } = recipeStats(r);
    const card = el('article', 'recipe');
    card.appendChild(el('h3', null, r.name));
    const ul = el('ul');
    for (const ing of r.items) {
      const s = findByCode(ing.supply_code);
      const li = el('li', s ? '' : 'missing');
      li.append(el('span', null, s ? s.name : `${ing.supply_code} (no existe aquí)`),
        el('span', null, `${fmt(ing.quantity)} ${unitOf(ing.unit).short}`));
      ul.appendChild(li);
    }
    if (!r.items.length) ul.appendChild(el('li', 'missing', 'Sin insumos'));
    card.appendChild(ul);
    if (problems.length) card.appendChild(el('p', 'hint', `⚠ ${problems.join(' · ')}`));
    const foot = el('div', 'recipe-foot');
    const info = el('div');
    info.append(el('strong', null, `Costo: ${money(cost)}`), el('div', 'hint', `Alcanza para ${canMake}`));
    foot.append(info, button('✎ Editar', null, () => openRecipe(r)));
    card.appendChild(foot);
    box.appendChild(card);
  }
}

/* =========================================================
   Ticket y registro de venta
   ========================================================= */
function addToTicket(id) {
  setTicket(id, (ticket.get(id) || 0) + 1);
  $('#sale-warn').hidden = true;
}

function setTicket(id, qty) {
  if (qty <= 0) ticket.delete(id);
  else ticket.set(id, qty);
  renderTiles();
  renderTicket();
}

async function registerSale() {
  const items = [...ticket].map(([recipe_id, qty]) => ({ recipe_id, qty }));
  if (!items.length) return;
  const btn = $('#sale-btn');
  btn.disabled = true;
  btn.textContent = 'Registrando…';
  try {
    await flushAll();
    const res = await api.registerSale(state.branchId, items);
    for (const row of res.supplies || []) upsertItem(row);
    ticket.clear();
    emit('items');
    emit('movement');
    const warn = $('#sale-warn');
    warn.textContent = '';
    if (res.warnings?.length) {
      warn.appendChild(el('strong', null, 'Venta registrada con avisos:'));
      const ul = el('ul');
      for (const w of res.warnings) ul.appendChild(el('li', null, w));
      warn.appendChild(ul);
      warn.hidden = false;
    } else {
      warn.hidden = true;
    }
    toast(`Venta registrada · ${res.units} producto${res.units === 1 ? '' : 's'} · ${res.supplies?.length || 0} insumos descontados`);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.textContent = 'Registrar venta';
    renderTicket();
  }
}

/* =========================================================
   Editor de recetas
   ========================================================= */
function supplyOptions(selectedCode) {
  const opts = [...state.items]
    .sort((a, b) => a.name.localeCompare(b.name, 'es'))
    .map((i) => ({ value: i.code, label: `${i.name} (${i.code})` }));
  if (selectedCode && !findByCode(selectedCode)) {
    opts.unshift({ value: selectedCode, label: `${selectedCode} — no existe en esta sucursal` });
  }
  return opts;
}

function ingredientRow(ing = null) {
  const row = el('div', 'ing');
  const sel = el('select');
  sel.setAttribute('aria-label', 'Insumo');
  setOptions(sel, [{ value: '', label: 'Elige un insumo…' }, ...supplyOptions(ing?.supply_code)], ing?.supply_code || '');
  const qty = el('input');
  qty.inputMode = 'decimal';
  qty.placeholder = 'Cant.';
  qty.value = ing ? String(Number(ing.quantity)) : '';
  qty.setAttribute('aria-label', 'Cantidad por unidad vendida');
  const unit = el('select');
  unit.setAttribute('aria-label', 'Unidad');
  const fillUnits = (keep) => {
    const s = findByCode(sel.value);
    const units = s ? compatibleUnits(s.unit) : ing?.unit ? [ing.unit] : Object.keys(UNITS);
    // Por defecto la unidad “pequeña” (g / ml) cuando la hay: es como se escribe una receta.
    const preferred = keep && units.includes(keep) ? keep : units.find((u) => u === 'g' || u === 'ml') || units[0];
    setOptions(unit, units.map((u) => ({ value: u, label: UNITS[u].short })), preferred);
  };
  fillUnits(ing?.unit);
  sel.addEventListener('change', () => { fillUnits(null); updateRecipeCost(); });
  qty.addEventListener('input', updateRecipeCost);
  unit.addEventListener('change', updateRecipeCost);
  const del = button('✕', 'x-btn', () => { row.remove(); updateRecipeCost(); }, { 'aria-label': 'Quitar insumo' });
  row.append(sel, qty, unit, del);
  return row;
}

function readIngredients() {
  return [...$('#rec-items').children].map((row) => {
    const [sel, qty, unit] = row.querySelectorAll('select, input');
    return { supply_code: sel.value, quantity: parseNum(qty.value), unit: unit.value };
  });
}

function updateRecipeCost() {
  const items = readIngredients().filter((i) => i.supply_code && i.quantity > 0);
  const box = $('#rec-cost');
  box.textContent = '';
  if (!items.length) return;
  let cost = 0;
  for (const i of items) {
    const s = findByCode(i.supply_code);
    const q = s ? convertQty(i.quantity, i.unit, s.unit) : null;
    if (q != null) cost += q * Number(s.unit_cost || 0);
  }
  box.appendChild(el('div', null, `Costo de insumos por unidad: ${money(cost)}`));
  box.appendChild(el('div', 'hint', 'Calculado con los costos unitarios de esta sucursal.'));
}

function openRecipe(r = null) {
  editing = r;
  $('#rec-title').textContent = r ? 'Editar receta' : 'Nueva receta';
  $('#rec-name').value = r?.name || '';
  $('#rec-err').textContent = '';
  $('#rec-delete').hidden = !r;
  const box = $('#rec-items');
  box.textContent = '';
  for (const ing of r?.items || []) box.appendChild(ingredientRow(ing));
  if (!r) box.appendChild(ingredientRow());
  updateRecipeCost();
  recDlg.showModal();
  if (!r) $('#rec-name').focus();
}

async function saveRecipe(ev) {
  ev.preventDefault();
  const err = $('#rec-err');
  const name = $('#rec-name').value.trim();
  const items = readIngredients().filter((i) => i.supply_code || !Number.isNaN(i.quantity));
  if (!name) return (err.textContent = 'Escribe el nombre del producto.');
  if (!items.length) return (err.textContent = 'Agrega al menos un insumo.');
  if (items.some((i) => !i.supply_code)) return (err.textContent = 'Elige el insumo en todas las filas (o quita las vacías).');
  if (items.some((i) => !(i.quantity > 0))) return (err.textContent = 'Todas las cantidades deben ser mayores que 0.');
  err.textContent = '';
  const btn = $('#rec-save');
  btn.disabled = true;
  try {
    await api.saveRecipe(editing?.id || null, name, items);
    closeRecipe();
    await loadRecipes();
    toast(editing ? 'Receta actualizada' : 'Receta creada');
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

async function deleteRecipe() {
  if (!editing || !confirm(`¿Eliminar la receta “${editing.name}”? Las ventas ya registradas no se modifican.`)) return;
  try {
    await api.deleteRecipe(editing.id);
    ticket.delete(editing.id);
    closeRecipe();
    await loadRecipes();
    toast('Receta eliminada');
  } catch (e) {
    $('#rec-err').textContent = e.message;
  }
}

export function initSales() {
  $('#tile-q').addEventListener('input', renderTiles);
  $('#sale-btn').addEventListener('click', registerSale);
  $('#recipe-add').addEventListener('click', () => {
    if (!state.items.length) return toast('Primero agrega insumos a esta sucursal.', 'error');
    openRecipe(null);
  });
  $('#rec-add-item').addEventListener('click', () => {
    $('#rec-items').appendChild(ingredientRow());
  });
  $('#rec-form').addEventListener('submit', saveRecipe);
  $('#rec-delete').addEventListener('click', deleteRecipe);
  onChange(({ type }) => {
    if (type === 'branch') { ticket.clear(); $('#sale-warn').hidden = true; }
    if (['item', 'items', 'recipes', 'branch'].includes(type) && state.view === 'sales') renderSales();
  });
}
