// Vista de inventario: KPIs, filtros, tarjetas de insumo y editor.
import { UNITS, CATEGORIES } from './config.js';
import * as api from './supabase-service.js';
import { $, $$, el, button, norm, round, fmt, money, parseNum, setOptions, toast, fmtDate, wireDialog } from './ui.js';
import {
  state, emit, onChange, findItem, upsertItem, unitOf, unitLabel, qtyText, categoryLabel,
  stockStatus, expiryStatus, expiryText, itemValue, summary, STOCK_LABEL, branchName, can,
} from './state.js';
import { openMovement } from './movement-modal.js';
import { wireExportMenu } from './export.js';
import { expandSearch } from './fx.js';

const PLACEHOLDER = 'assets/placeholder.svg';
const SYNC_DELAY = 600; // ms para agrupar toques rápidos de + / −

const filters = { query: '', category: 'all', status: null };
const pending = new Map(); // id -> { delta, timer } cambios de stock aún sin enviar
const editor = { item: null, newImage: null, clearImage: false };
let lastCount = null; // último conteo físico de la sucursal

/** “hoy”, “ayer”, “hace 3 días” */
function ago(ts) {
  const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((start(new Date()) - start(new Date(ts))) / 86400000);
  return days <= 0 ? 'hoy' : days === 1 ? 'ayer' : `hace ${days} días`;
}

/* =========================================================
   Render
   ========================================================= */
export function renderInventory() {
  renderKpis();
  renderCategoryChips();
  renderList();
}

function renderKpis() {
  const s = summary();
  $('#k-value').textContent = money(s.value);
  $('#k-value-sub').textContent = `${state.items.length} insumos · ${branchName()}`
    + (lastCount ? ` · último conteo ${ago(lastCount.created_at)}` : '');
  for (const k of ['low', 'out', 'soon', 'expired']) {
    $(`#k-${k}`).textContent = s[k];
    const btn = $(`.kpi-btn[data-status="${k}"]`);
    btn.classList.toggle('zero', s[k] === 0);
    btn.classList.toggle('on', filters.status === k);
    btn.setAttribute('aria-pressed', String(filters.status === k));
  }

  // Aviso general + insignia de la pestaña Compras
  const toBuy = s.low + s.out;
  const badge = $('#buy-badge');
  badge.hidden = toBuy === 0;
  badge.textContent = toBuy;
  const parts = [];
  if (s.out) parts.push(`${s.out} agotado${s.out > 1 ? 's' : ''}`);
  if (s.low) parts.push(`${s.low} con stock bajo`);
  if (s.expired) parts.push(`${s.expired} vencido${s.expired > 1 ? 's' : ''}`);
  if (s.soon) parts.push(`${s.soon} por vencer`);
  const strip = $('#alert-strip');
  strip.hidden = parts.length === 0;
  strip.classList.toggle('bad', Boolean(s.out || s.expired));
  $('#alert-text').textContent = `⚠ ${parts.join(' · ')}`;
  $('#alert-go').hidden = toBuy === 0;

  const f = $('#status-filter');
  f.hidden = !filters.status;
  if (filters.status) {
    f.textContent = 'Mostrando: ';
    f.appendChild(button(`${STATUS_FILTERS[filters.status]} ✕`, null, () => setStatus(null)));
  }
}

const STATUS_FILTERS = { low: 'Stock bajo', out: 'Agotados', soon: 'Por vencer', expired: 'Vencidos' };

function renderCategoryChips() {
  const box = $('#cat-chips');
  const counts = {};
  for (const i of state.items) counts[i.category] = (counts[i.category] || 0) + 1;
  box.textContent = '';
  const chip = (key, label, n) => {
    const b = button(label, filters.category === key ? 'on' : '', () => {
      filters.category = key;
      renderCategoryChips();
      renderList();
    });
    b.setAttribute('aria-pressed', String(filters.category === key));
    b.appendChild(el('span', 'count', `(${n})`));
    box.appendChild(b);
  };
  chip('all', 'Todas', state.items.length);
  for (const [key, label] of Object.entries(CATEGORIES)) {
    if (key === 'otros' && !counts.otros) continue;
    chip(key, label, counts[key] || 0);
  }
}

function setStatus(status) {
  filters.status = filters.status === status ? null : status;
  renderKpis();
  renderList();
}

function visibleItems() {
  const q = norm(filters.query.trim());
  return state.items.filter((i) => {
    if (filters.category !== 'all' && i.category !== filters.category) return false;
    if (filters.status) {
      const st = filters.status === 'soon' || filters.status === 'expired' ? expiryStatus(i) : stockStatus(i);
      if (st !== filters.status) return false;
    }
    return !q || norm(i.name).includes(q) || norm(i.code).includes(q) || norm(i.supplier).includes(q);
  });
}

function renderList() {
  const list = $('#list');
  list.textContent = '';
  if (!state.branchId) {
    list.appendChild(el('div', 'empty', can('admin')
      ? 'Crea una sucursal o bodega en el selector superior para empezar.'
      : 'Aún no tienes sucursales asignadas. Pide a un administrador que te dé acceso.'));
    return;
  }
  const items = visibleItems();
  if (!items.length) {
    const msg = filters.query.trim()
      ? `No encontramos “${filters.query.trim()}”.`
      : state.items.length
        ? 'No hay insumos con estos filtros.'
        : can('admin') ? 'Aún no hay insumos en esta sucursal. Usa “+ Añadir insumo”.' : 'Aún no hay insumos en esta sucursal.';
    list.appendChild(el('div', 'empty', msg));
    return;
  }
  for (const i of items) list.appendChild(renderCard(i));
}

export function refreshCard(id) {
  renderKpis();
  const old = document.querySelector(`.card[data-id="${id}"]`);
  const item = findItem(id);
  if (!old || !item || old.dataset.stale) return;
  // Si el usuario está escribiendo la cantidad, se actualiza al salir del campo.
  if (document.activeElement?.matches('.qty input') && old.contains(document.activeElement)) return;
  // Evita que el 'blur' disparado durante el reemplazo reemplace la tarjeta otra vez.
  old.dataset.stale = '1';
  old.replaceWith(renderCard(item));
}

function renderCard(i) {
  const st = stockStatus(i);
  const ex = expiryStatus(i);
  const card = el('article', `card s-${st}${ex ? ` x-${ex}` : ''}`);
  card.dataset.id = i.id;

  // Cabecera
  const head = el('div', 'card-head');
  const img = el('img', 'thumb');
  img.src = i.image_url || PLACEHOLDER;
  img.alt = '';
  img.loading = 'lazy';
  img.onerror = () => { img.onerror = null; img.src = PLACEHOLDER; };
  const meta = el('div', 'meta');
  const top = el('div', 'meta-top');
  top.append(el('span', 'code', i.code), el('span', 'cat-tag', categoryLabel(i.category)));
  meta.appendChild(top);
  meta.appendChild(el('h3', null, i.name));
  if (i.description) meta.appendChild(el('p', null, i.description));
  if (i.supplier) meta.appendChild(el('span', 'supplier', `Proveedor: ${i.supplier}`));
  head.append(img, meta);

  // Estado
  const badges = el('div', 'badges');
  badges.appendChild(el('span', `badge ${{ ok: 'ok', low: 'warn', out: 'bad' }[st]}`, STOCK_LABEL[st]));
  if (i.expires_at) {
    badges.appendChild(el('span', `badge ${ex === 'expired' ? 'bad' : ex === 'soon' ? 'warn' : 'ok'}`,
      ex ? expiryText(i) : `Vence ${fmtDate(i.expires_at)}`));
  }

  // Contador (solo encargados y administradores cambian el stock a mano)
  const editable = can('encargado');
  const step = unitOf(i.unit).step;
  const stock = el('div', `stock${editable ? '' : ' readonly'}`);
  const qty = el('div', 'qty');
  const input = el('input');
  input.type = 'text';
  input.inputMode = 'decimal';
  input.value = fmt(i.quantity);
  input.setAttribute('aria-label', `Cantidad de ${i.name}`);
  input.readOnly = !editable;
  if (editable) {
    input.onfocus = () => { input.value = String(Number(i.quantity)); input.select(); };
    input.onkeydown = (ev) => {
      if (ev.key === 'Enter') input.blur();
      if (ev.key === 'Escape') { input.value = String(Number(i.quantity)); input.blur(); }
    };
    input.onblur = () => { if (!card.dataset.stale) setQuantity(i.id, input.value); };
  }
  qty.append(input, el('span', 'unit', unitLabel(i.unit, i.quantity)));
  if (Number(i.min_stock) > 0) qty.appendChild(el('span', 'min-line', `Mín. ${qtyText(i.min_stock, i.unit)}`));
  if (editable) {
    const minus = button('−', 'step minus', () => bump(i.id, -step), { 'aria-label': `Restar ${fmt(step)} a ${i.name}` });
    minus.disabled = Number(i.quantity) <= 0;
    const plus = button('+', 'step plus', () => bump(i.id, step), { 'aria-label': `Sumar ${fmt(step)} a ${i.name}` });
    stock.append(minus, qty, plus);
  } else {
    stock.append(qty);
  }

  // Pie: valor + acciones
  const foot = el('div', 'card-foot');
  const value = el('div', 'value');
  value.append(el('strong', null, money(itemValue(i))),
    el('span', null, Number(i.unit_cost) > 0 ? `${money(i.unit_cost)} / ${unitOf(i.unit).short}` : 'Sin costo'));
  const btns = el('div', 'card-btns');
  if (can('admin')) btns.append(button('✎ Editar', null, () => openEditor(i)));
  btns.append(can('encargado')
    ? button('⇅ Movimiento', null, () => openMovement({ supplyId: i.id }))
    : button('⚠ Merma', 'waste-btn', () => openMovement({ supplyId: i.id, type: 'merma' })));
  foot.append(value, btns);

  card.append(head, badges, stock, foot);
  return card;
}

/* =========================================================
   Stock rápido (+ / − y edición directa) — quedan como “Ajuste”
   ========================================================= */
function bump(id, delta) {
  const item = findItem(id);
  if (!item) return;
  const next = Math.max(0, round(Number(item.quantity) + delta));
  if (next === Number(item.quantity)) return;
  const real = round(next - Number(item.quantity));
  item.quantity = next;
  emit('item', id);
  navigator.vibrate?.(8);

  const p = pending.get(id) || { delta: 0, timer: null };
  p.delta = round(p.delta + real);
  clearTimeout(p.timer);
  p.timer = setTimeout(() => flush(id), SYNC_DELAY);
  pending.set(id, p);
}

export async function flush(id) {
  const p = pending.get(id);
  if (!p) return;
  clearTimeout(p.timer);
  pending.delete(id);
  if (!p.delta) return;
  let row;
  try {
    row = await api.adjustQuantity(id, p.delta);
  } catch (e) {
    toast(e.message, 'error');
    return reloadItems();
  }
  if (row && findItem(id) && !pending.has(id)) {
    upsertItem(row);
    emit('item', id);
  }
}
export const flushAll = () => Promise.all([...pending.keys()].map(flush));
export const hasPending = (id) => pending.has(id);
export function dropPending(id) {
  clearTimeout(pending.get(id)?.timer);
  pending.delete(id);
}

async function reloadItems() {
  try {
    state.items = await api.listSupplies(state.branchId);
    emit('items');
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function setQuantity(id, raw) {
  const item = findItem(id);
  if (!item) return;
  const n = parseNum(raw);
  if (Number.isNaN(n)) {
    toast('Cantidad no válida', 'error');
    return refreshCard(id);
  }
  if (n === Number(item.quantity)) return refreshCard(id);
  await flush(id);
  const backup = { ...item };
  item.quantity = n;
  refreshCard(id);
  try {
    // Queda en el historial como Ajuste (igual que un conteo rápido).
    upsertItem(await api.registerMovement({ supplyId: id, reason: 'ajuste', quantity: n, note: 'Edición directa' }));
    emit('movement');
  } catch (e) {
    Object.assign(item, backup);
    toast(e.message, 'error');
  }
  emit('item', id);
}

/* =========================================================
   Editor (añadir / editar insumo)
   ========================================================= */
const dlg = $('#editor');
const closeEditor = wireDialog(dlg, () => {
  const prev = $('#ed-preview').src;
  if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
});

export function openEditor(item = null) {
  editor.item = item;
  editor.newImage = null;
  editor.clearImage = false;
  $('#ed-title').textContent = item ? 'Editar insumo' : 'Añadir insumo';
  $('#ed-qty-label').textContent = item ? 'Cantidad actual' : 'Cantidad inicial';
  $('#ed-qty-hint').hidden = !item;
  $('#ed-code').value = item?.code || '';
  $('#ed-name').value = item?.name || '';
  $('#ed-desc').value = item?.description || '';
  $('#ed-supplier').value = item?.supplier || '';
  $('#ed-cat').value = item?.category || (filters.category !== 'all' ? filters.category : 'cafe_grano');
  $('#ed-unit').value = item?.unit || 'unidades';
  $('#ed-qty').value = item ? String(Number(item.quantity)) : '';
  $('#ed-cost').value = item && Number(item.unit_cost) ? String(Number(item.unit_cost)) : '';
  $('#ed-min').value = item && Number(item.min_stock) ? String(Number(item.min_stock)) : '';
  $('#ed-exp').value = item?.expires_at || '';
  $('#ed-file').value = '';
  $('#ed-err').textContent = '';
  $('#ed-delete').hidden = !item;
  updateUnitName();
  setPreview(item?.image_url || null);
  setOptions($('#suppliers'), [...new Set(state.items.map((i) => i.supplier).filter(Boolean))].sort().map((s) => ({ value: s, label: s })));
  dlg.showModal();
  if (!item) $('#ed-code').focus();
}

function updateUnitName() {
  $('#ed-unit-name').textContent = unitOf($('#ed-unit').value).one;
}

function setPreview(url) {
  $('#ed-preview').src = url || PLACEHOLDER;
  $('#ed-img-clear').hidden = !url;
}

/** Redimensiona fotos del celular (máx. 800 px, WEBP/JPEG) antes de subirlas. */
async function optimizeImage(file, max = 800) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  const toBlob = (type) => new Promise((r) => canvas.toBlob(r, type, 0.82));
  let blob = await toBlob('image/webp');
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg');
  return new File([blob], `foto.${blob.type === 'image/webp' ? 'webp' : 'jpg'}`, { type: blob.type });
}

async function saveEditor(ev) {
  ev.preventDefault();
  const err = $('#ed-err');
  const num = (sel) => ($(sel).value.trim() === '' ? 0 : parseNum($(sel).value));
  const data = {
    code: $('#ed-code').value.trim().toUpperCase(),
    name: $('#ed-name').value.trim(),
    description: $('#ed-desc').value.trim(),
    supplier: $('#ed-supplier').value.trim(),
    category: $('#ed-cat').value,
    unit: $('#ed-unit').value,
    quantity: parseNum($('#ed-qty').value),
    unit_cost: num('#ed-cost'),
    min_stock: num('#ed-min'),
    expires_at: $('#ed-exp').value || null,
  };
  if (!data.code) return (err.textContent = 'El código es obligatorio.');
  if (!data.name) return (err.textContent = 'El nombre es obligatorio.');
  if (Number.isNaN(data.quantity)) return (err.textContent = 'Ingresa una cantidad válida (ej. 12 o 12.5).');
  if (Number.isNaN(data.unit_cost)) return (err.textContent = 'El costo unitario no es válido.');
  if (Number.isNaN(data.min_stock)) return (err.textContent = 'El stock mínimo no es válido.');
  err.textContent = '';

  const btn = $('#ed-save');
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  const editing = editor.item;
  const oldUrl = editing?.image_url || null;
  let uploaded = null;
  try {
    if (editor.newImage) uploaded = await api.uploadSupplyImage(editor.newImage, state.branchId);
    if (uploaded) data.image_url = uploaded;
    else if (editor.clearImage) data.image_url = null;

    if (editing) {
      await flush(editing.id);
      if (data.quantity === Number(findItem(editing.id)?.quantity)) delete data.quantity; // no generar ajuste vacío
      upsertItem(await api.updateSupply(editing.id, data));
    } else {
      upsertItem(await api.createSupply({ ...data, branch_id: state.branchId }));
    }
    if (oldUrl && (uploaded || editor.clearImage)) api.removeImageIfUnused(oldUrl).catch(() => {});
    state.items.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    closeEditor();
    emit('items');
    toast(editing ? 'Cambios guardados' : 'Insumo añadido');
  } catch (e) {
    if (uploaded) api.removeSupplyImage(uploaded).catch(() => {});
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar';
  }
}

async function deleteFromEditor() {
  const item = editor.item;
  if (!item || !confirm(`¿Eliminar “${item.name}” del inventario? Esta acción no se puede deshacer.\n\nSu historial de movimientos se conserva.`)) return;
  try {
    dropPending(item.id);
    await api.deleteSupply(item.id, item.image_url);
    state.items = state.items.filter((i) => i.id !== item.id);
    closeEditor();
    emit('items');
    toast('Insumo eliminado');
  } catch (e) {
    $('#ed-err').textContent = e.message;
  }
}

/* =========================================================
   Exportación del inventario
   ========================================================= */
function inventoryReport() {
  const rows = state.items.map((i) => ({
    code: i.code,
    name: i.name,
    category: categoryLabel(i.category),
    supplier: i.supplier,
    quantity: Number(i.quantity),
    unit: unitOf(i.unit).short,
    min: Number(i.min_stock),
    status: STOCK_LABEL[stockStatus(i)],
    expires: i.expires_at ? `${fmtDate(i.expires_at)}${expiryStatus(i) ? ` (${expiryText(i)})` : ''}` : '',
    cost: Number(i.unit_cost),
    value: itemValue(i),
  }));
  rows.push({ _style: 'total', name: 'VALOR TOTAL DEL INVENTARIO', value: summary().value });
  return {
    title: 'Inventario general',
    subtitle: `Sucursal: ${branchName()} · ${state.items.length} insumos`,
    filename: `inventario-${norm(branchName()).replace(/\W+/g, '-')}`,
    columns: [
      { key: 'code', label: 'Código' }, { key: 'name', label: 'Insumo' }, { key: 'category', label: 'Categoría' },
      { key: 'supplier', label: 'Proveedor' }, { key: 'quantity', label: 'Cantidad', type: 'num' },
      { key: 'unit', label: 'Unidad' }, { key: 'min', label: 'Stock mín.', type: 'num' },
      { key: 'status', label: 'Estado' }, { key: 'expires', label: 'Vencimiento' },
      { key: 'cost', label: 'Costo unit.', type: 'money' }, { key: 'value', label: 'Valor', type: 'money' },
    ],
    rows,
  };
}

/* =========================================================
   Inicialización
   ========================================================= */
export function initInventory() {
  setOptions($('#ed-unit'), Object.entries(UNITS).map(([value, u]) => ({ value, label: u.label })));
  setOptions($('#ed-cat'), Object.entries(CATEGORIES).map(([value, label]) => ({ value, label })));
  $('#ed-unit').addEventListener('change', updateUnitName);

  expandSearch($('#q-box'));
  $('#q').addEventListener('input', (ev) => {
    filters.query = ev.target.value;
    $('#q-clear').hidden = !filters.query;
    renderList();
  });
  $('#q-clear').addEventListener('click', () => {
    filters.query = '';
    $('#q').value = '';
    $('#q-clear').hidden = true;
    renderList();
    $('#q').focus();
  });
  $$('.kpi-btn').forEach((b) => b.addEventListener('click', () => setStatus(b.dataset.status)));

  $('#add-btn').addEventListener('click', () => openEditor(null));
  $('#waste-btn').addEventListener('click', () => openMovement({ type: 'merma' }));
  $('#ed-form').addEventListener('submit', saveEditor);
  $('#ed-delete').addEventListener('click', deleteFromEditor);
  $('#ed-file').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) return ($('#ed-err').textContent = 'El archivo debe ser una imagen.');
    try {
      editor.newImage = await optimizeImage(file);
      editor.clearImage = false;
      setPreview(URL.createObjectURL(editor.newImage));
    } catch {
      $('#ed-err').textContent = 'No se pudo leer la imagen.';
    }
  });
  $('#ed-img-clear').addEventListener('click', () => {
    editor.newImage = null;
    editor.clearImage = true;
    $('#ed-file').value = '';
    setPreview(null);
  });

  wireExportMenu($('.export[data-scope="inventory"]'), inventoryReport, (e) => toast(e.message, 'error'));

  onChange(({ type, id }) => {
    if (type === 'item') return refreshCard(id);
    if (type === 'items') return renderInventory();
    if (type === 'branch' || type === 'count') loadLastCount();
  });
}

async function loadLastCount() {
  lastCount = null;
  const branch = state.branchId;
  if (!branch) return;
  const c = await api.lastCount(branch);
  if (branch !== state.branchId) return;
  lastCount = c;
  if (state.view === 'inventory') renderKpis();
}

export function resetInventoryFilters() {
  filters.category = 'all';
  filters.status = null;
}
