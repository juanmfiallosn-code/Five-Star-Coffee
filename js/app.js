// =========================================================
// Five Star Coffee · Inventario de insumos (UI)
// =========================================================
import { isConfigured, UNITS } from './config.js';
import * as api from './supabase-service.js';

const PLACEHOLDER = 'assets/placeholder.svg';
const BRANCH_KEY = 'fsc.branch';
const SYNC_DELAY = 600; // ms para agrupar toques rápidos de + / -

const state = {
  session: null,
  branches: [],
  branchId: null,
  items: [],
  filter: 'all',
  query: '',
  editing: null,      // insumo en edición (null = nuevo)
  newImage: null,     // File optimizado pendiente de subir
  clearImage: false,  // quitar la foto actual al guardar
  unsubscribe: null,
};
const pending = new Map(); // id -> { delta, timer } cambios de stock sin sincronizar

/* ---------- Utilidades ---------- */
const $ = (s) => document.querySelector(s);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const round = (n) => Math.round(n * 1000) / 1000;
const fmt = (n) => Number(n).toLocaleString('es-HN', { maximumFractionDigits: 3 });
/** Acepta "12,5" o "12.5". Devuelve NaN si no es un número válido ≥ 0. */
function parseQty(v) {
  const n = Number(String(v).trim().replace(',', '.'));
  return String(v).trim() === '' || !Number.isFinite(n) || n < 0 ? NaN : round(n);
}
const isOut = (i) => i.out_of_stock || Number(i.quantity) <= 0;
const unitOf = (i) => UNITS[i.unit] || UNITS.unidades;
const unitLabel = (i) => (Number(i.quantity) === 1 ? unitOf(i).one : unitOf(i).many);
const findItem = (id) => state.items.find((i) => i.id === id);

let toastTimer;
function toast(msg, type = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast ${type}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2800);
}

function show(view) {
  for (const v of ['config', 'login', 'app']) $(`#${v}-view`).hidden = v !== view;
}

/* ---------- Arranque y sesión ---------- */
async function boot() {
  if (!isConfigured || !api.supabase) return show('config');
  api.onAuthChange((session) => {
    const changed = (session?.user?.id || null) !== (state.session?.user?.id || null);
    state.session = session;
    if (changed) route();
  });
  try {
    state.session = await api.getSession();
  } catch {
    state.session = null;
  }
  route();
}

let routedUser; // usuario para el que ya se mostró la vista (evita cargar dos veces)
function route() {
  const uid = state.session?.user?.id || null;
  if (uid === routedUser) return;
  routedUser = uid;
  if (!state.session) {
    state.unsubscribe?.();
    state.unsubscribe = null;
    state.items = [];
    show('login');
    $('#l-mail').focus();
    return;
  }
  show('app');
  $('#user-mail').textContent = state.session.user.email || '';
  loadBranches();
}

$('#login-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = ev.submitter || $('#login-form button');
  const email = $('#l-mail').value.trim();
  const pass = $('#l-pass').value;
  $('#l-err').textContent = '';
  if (!email || !pass) return ($('#l-err').textContent = 'Ingresa tu correo y contraseña.');
  btn.disabled = true;
  try {
    await api.signIn(email, pass);
    $('#l-pass').value = '';
  } catch (e) {
    $('#l-err').textContent = e.message;
  } finally {
    btn.disabled = false;
  }
});

$('#logout').addEventListener('click', async () => {
  await flushAll();
  try { await api.signOut(); } catch (e) { toast(e.message, 'error'); }
});

/* ---------- Sucursales ---------- */
async function loadBranches() {
  try {
    state.branches = await api.listBranches();
  } catch (e) {
    return toast(e.message, 'error');
  }
  const saved = localStorage.getItem(BRANCH_KEY);
  const exists = state.branches.some((b) => b.id === saved);
  renderBranches(exists ? saved : state.branches[0]?.id || null);
  selectBranch($('#branch').value || null);
}

function renderBranches(selectedId) {
  const sel = $('#branch');
  sel.textContent = '';
  for (const b of state.branches) {
    const o = el('option', null, b.name);
    o.value = b.id;
    sel.appendChild(o);
  }
  const add = el('option', null, '+ Nueva sucursal…');
  add.value = '__new__';
  sel.appendChild(add);
  if (selectedId) {
    const current = state.branches.find((b) => b.id === selectedId);
    const del = el('option', null, `🗑 Eliminar “${current?.name || 'sucursal'}”…`);
    del.value = '__delete__';
    sel.appendChild(del);
  }
  sel.value = selectedId || '__new__';
}

$('#branch').addEventListener('change', async (ev) => {
  if (ev.target.value === '__delete__') return removeBranch();
  if (ev.target.value !== '__new__') {
    renderBranches(ev.target.value);
    return selectBranch(ev.target.value);
  }
  const name = (prompt('Nombre de la nueva sucursal o bodega:') || '').trim();
  if (!name) return renderBranches(state.branchId);
  try {
    const b = await api.createBranch(name);
    state.branches.push(b);
    state.branches.sort((a, c) => a.name.localeCompare(c.name, 'es'));
    renderBranches(b.id);
    selectBranch(b.id);
    toast(`Sucursal “${b.name}” creada`);
  } catch (e) {
    toast(e.message, 'error');
    renderBranches(state.branchId);
  }
});

/** Eliminar la sucursal seleccionada, con advertencia previa. */
async function removeBranch() {
  const branch = state.branches.find((b) => b.id === state.branchId);
  renderBranches(state.branchId); // devolver el selector a la sucursal actual
  if (!branch) return;
  const n = state.items.length;
  const ok = confirm(
    `¿Seguro que quieres eliminar la sucursal “${branch.name}”?\n\n` +
      (n
        ? `Se borrarán también sus ${n} insumo${n === 1 ? '' : 's'} y sus fotos. `
        : 'La sucursal no tiene insumos. ') +
      'Esta acción no se puede deshacer.',
  );
  if (!ok) return;
  // Si tiene insumos, pedir el nombre exacto como segunda confirmación.
  if (n) {
    const typed = prompt(`Para confirmar, escribe el nombre de la sucursal:\n${branch.name}`);
    if (typed === null) return;
    if (typed.trim().toLowerCase() !== branch.name.trim().toLowerCase()) {
      return toast('El nombre no coincide. No se eliminó nada.', 'error');
    }
  }
  try {
    await flushAll();
    await api.deleteBranch(branch.id);
  } catch (e) {
    return toast(e.message, 'error');
  }
  state.branches = state.branches.filter((b) => b.id !== branch.id);
  if (localStorage.getItem(BRANCH_KEY) === branch.id) localStorage.removeItem(BRANCH_KEY);
  const next = state.branches[0]?.id || null;
  renderBranches(next);
  selectBranch(next);
  toast(`Sucursal “${branch.name}” eliminada`);
}

let loadSeq = 0; // solo la carga más reciente puede abrir el canal en tiempo real
async function selectBranch(id) {
  const seq = ++loadSeq;
  await flushAll();
  if (seq !== loadSeq) return;
  state.unsubscribe?.();
  state.unsubscribe = null;
  state.branchId = id;
  state.items = [];
  $('#add-btn').disabled = !id;
  if (!id) {
    $('#loading').hidden = true;
    return renderList();
  }
  localStorage.setItem(BRANCH_KEY, id);
  $('#loading').hidden = false;
  $('#list').textContent = '';
  try {
    const rows = await api.listSupplies(id);
    if (seq !== loadSeq) return; // hubo otra carga (o cambio de sucursal) mientras tanto
    state.items = rows;
    state.unsubscribe?.();
    state.unsubscribe = api.subscribeToSupplies(id, onRemoteChange);
  } catch (e) {
    toast(e.message, 'error');
  }
  $('#loading').hidden = true;
  renderList();
}

/** Cambios hechos desde otro teléfono (Supabase Realtime). */
function onRemoteChange(type, row, old) {
  if (type === 'DELETE') {
    state.items = state.items.filter((i) => i.id !== old.id);
    return renderList();
  }
  if (!row || row.branch_id !== state.branchId || pending.has(row.id)) return;
  const idx = state.items.findIndex((i) => i.id === row.id);
  if (idx >= 0) {
    state.items[idx] = { ...state.items[idx], ...row };
    refreshCard(row.id);
  } else {
    state.items.push(row);
    state.items.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    renderList();
  }
}

/* ---------- Render de la lista ---------- */
function visibleItems() {
  const q = norm(state.query.trim());
  return state.items.filter((i) => {
    if (state.filter === 'out' && !isOut(i)) return false;
    return !q || norm(i.name).includes(q) || norm(i.code).includes(q) || norm(i.description).includes(q);
  });
}

function updateCounts() {
  $('#c-all').textContent = `(${state.items.length})`;
  $('#c-out').textContent = `(${state.items.filter(isOut).length})`;
}

function renderList() {
  updateCounts();
  const list = $('#list');
  list.textContent = '';
  if (!state.branchId) {
    list.appendChild(el('div', 'empty', 'Crea una sucursal o bodega en el selector superior para empezar.'));
    return;
  }
  const items = visibleItems();
  if (!items.length) {
    const msg = state.query.trim()
      ? `No encontramos “${state.query.trim()}” en esta sucursal.`
      : state.filter === 'out'
        ? '¡Todo en orden! No hay insumos agotados.'
        : 'Aún no hay insumos en esta sucursal. Usa “+ Añadir insumo”.';
    list.appendChild(el('div', 'empty', msg));
    return;
  }
  for (const i of items) list.appendChild(renderCard(i));
}

function refreshCard(id) {
  updateCounts();
  const old = document.querySelector(`.card[data-id="${id}"]`);
  const item = findItem(id);
  if (!old || !item || old.dataset.stale) return;
  // Si el usuario está escribiendo la cantidad en esta tarjeta, no la reemplazamos:
  // se actualiza sola al salir del campo (onblur → setQuantity → refreshCard).
  if (document.activeElement?.matches('.qty input') && old.contains(document.activeElement)) return;
  // Marcar la tarjeta vieja evita que un 'blur' disparado durante el reemplazo
  // intente reemplazarla otra vez (causa del error “replaceWith … no longer a child”).
  old.dataset.stale = '1';
  old.replaceWith(renderCard(item));
}

function renderCard(i) {
  const out = isOut(i);
  const card = el('article', `card${out ? ' out' : ''}`);
  card.dataset.id = i.id;

  // Cabecera: foto + datos
  const head = el('div', 'card-head');
  const img = el('img', 'thumb');
  img.src = i.image_url || PLACEHOLDER;
  img.alt = '';
  img.loading = 'lazy';
  img.onerror = () => { img.onerror = null; img.src = PLACEHOLDER; };
  const meta = el('div', 'meta');
  const top = el('div', 'meta-top');
  top.appendChild(el('span', 'code', i.code));
  top.appendChild(el('span', `badge ${out ? 'no' : 'ok'}`, out ? 'Agotado' : 'Disponible'));
  meta.appendChild(top);
  meta.appendChild(el('h3', null, i.name));
  if (i.description) meta.appendChild(el('p', null, i.description));
  head.append(img, meta);

  // Contador de stock
  const step = unitOf(i).step;
  const stock = el('div', 'stock');
  const minus = el('button', 'step minus', '−');
  minus.type = 'button';
  minus.setAttribute('aria-label', `Restar ${fmt(step)} a ${i.name}`);
  minus.disabled = Number(i.quantity) <= 0;
  minus.onclick = () => bump(i.id, -step);
  const qty = el('div', 'qty');
  const input = el('input');
  input.type = 'text';
  input.inputMode = 'decimal';
  input.value = fmt(i.quantity);
  input.setAttribute('aria-label', `Cantidad de ${i.name}`);
  input.onfocus = () => { input.value = String(Number(i.quantity)); input.select(); };
  input.onkeydown = (ev) => { if (ev.key === 'Enter') input.blur(); if (ev.key === 'Escape') { input.value = String(Number(i.quantity)); input.blur(); } };
  input.onblur = () => { if (!card.dataset.stale) setQuantity(i.id, input.value); };
  qty.append(input, el('span', 'unit', unitLabel(i)));
  const plus = el('button', 'step plus', '+');
  plus.type = 'button';
  plus.setAttribute('aria-label', `Sumar ${fmt(step)} a ${i.name}`);
  plus.onclick = () => bump(i.id, step);
  stock.append(minus, qty, plus);

  // Acciones
  const foot = el('div', 'card-foot');
  const edit = el('button', null, '✎ Editar');
  edit.type = 'button';
  edit.onclick = () => openEditor(i);
  const tog = el('label', 'toggle');
  const chk = el('input');
  chk.type = 'checkbox';
  chk.checked = out;
  chk.onchange = () => toggleOut(i.id, chk.checked);
  tog.append(el('span', null, 'Agotado'), chk, el('span', 'track'));
  foot.append(edit, tog);

  card.append(head, stock, foot);
  return card;
}

/* ---------- Acciones de stock ---------- */
/** + / − : actualiza al instante y agrupa toques rápidos en una sola llamada. */
function bump(id, delta) {
  const item = findItem(id);
  if (!item) return;
  const next = Math.max(0, round(Number(item.quantity) + delta));
  if (next === Number(item.quantity)) return;
  const real = round(next - Number(item.quantity));
  item.quantity = next;
  if (real > 0) item.out_of_stock = false;
  refreshCard(id);
  navigator.vibrate?.(8);

  const p = pending.get(id) || { delta: 0, timer: null };
  p.delta = round(p.delta + real);
  clearTimeout(p.timer);
  p.timer = setTimeout(() => flush(id), SYNC_DELAY);
  pending.set(id, p);
}

async function flush(id) {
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
    return selectBranch(state.branchId); // recarga para mostrar el valor real
  }
  const item = findItem(id);
  if (row && item && !pending.has(id)) {
    Object.assign(item, row);
    refreshCard(id);
  }
}
const flushAll = () => Promise.all([...pending.keys()].map(flush));

/** Edición directa del número (permite decimales exactos). */
async function setQuantity(id, raw) {
  const item = findItem(id);
  if (!item) return;
  const n = parseQty(raw);
  if (Number.isNaN(n)) {
    toast('Cantidad no válida', 'error');
    return refreshCard(id);
  }
  if (n === Number(item.quantity)) return refreshCard(id);
  await flush(id);
  await save(id, { quantity: n, ...(n > 0 ? { out_of_stock: false } : {}) });
}

/** Interruptor “Agotado”: lo marca sin existencias y pone el stock en 0. */
async function toggleOut(id, on) {
  await flush(id);
  await save(id, on ? { out_of_stock: true, quantity: 0 } : { out_of_stock: false });
  if (on) toast('Marcado como agotado');
}

async function save(id, changes) {
  const item = findItem(id);
  const backup = { ...item };
  Object.assign(item, changes);
  refreshCard(id);
  let row;
  try {
    row = await api.updateSupply(id, changes);
  } catch (e) {
    row = backup;
    toast(e.message, 'error');
  }
  Object.assign(item, row);
  refreshCard(id);
}

/* ---------- Búsqueda y filtros ---------- */
$('#q').addEventListener('input', (ev) => {
  state.query = ev.target.value;
  $('#q-clear').hidden = !state.query;
  renderList();
});
$('#q-clear').addEventListener('click', () => {
  state.query = '';
  $('#q').value = '';
  $('#q-clear').hidden = true;
  renderList();
  $('#q').focus();
});
document.querySelectorAll('[data-filter]').forEach((b) =>
  b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach((x) => {
      x.classList.toggle('on', x === b);
      x.setAttribute('aria-pressed', String(x === b));
    });
    renderList();
  }),
);

/* ---------- Modal Añadir / Editar ---------- */
const dlg = $('#editor');
for (const [value, u] of Object.entries(UNITS)) {
  const o = el('option', null, u.label);
  o.value = value;
  $('#ed-unit').appendChild(o);
}

function openEditor(item = null) {
  state.editing = item;
  state.newImage = null;
  state.clearImage = false;
  $('#ed-title').textContent = item ? 'Editar insumo' : 'Añadir insumo';
  $('#ed-qty-label').firstChild.textContent = item ? 'Cantidad actual' : 'Cantidad inicial';
  $('#ed-code').value = item?.code || '';
  $('#ed-name').value = item?.name || '';
  $('#ed-desc').value = item?.description || '';
  $('#ed-unit').value = item?.unit || 'unidades';
  $('#ed-qty').value = item ? String(Number(item.quantity)) : '';
  $('#ed-file').value = '';
  $('#ed-err').textContent = '';
  $('#ed-delete').hidden = !item;
  setPreview(item?.image_url || null);
  dlg.showModal();
  if (!item) $('#ed-code').focus();
}
function closeEditor() {
  if (dlg.open) dlg.close();
  const prev = $('#ed-preview').src;
  if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
}
function setPreview(url) {
  $('#ed-preview').src = url || PLACEHOLDER;
  $('#ed-img-clear').hidden = !url;
}

$('#add-btn').addEventListener('click', () => openEditor(null));
$('#ed-close').addEventListener('click', closeEditor);
$('#ed-cancel').addEventListener('click', closeEditor);
dlg.addEventListener('click', (ev) => { if (ev.target === dlg) closeEditor(); });

$('#ed-file').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) return ($('#ed-err').textContent = 'El archivo debe ser una imagen.');
  try {
    state.newImage = await optimizeImage(file);
    state.clearImage = false;
    setPreview(URL.createObjectURL(state.newImage));
  } catch {
    $('#ed-err').textContent = 'No se pudo leer la imagen.';
  }
});
$('#ed-img-clear').addEventListener('click', () => {
  state.newImage = null;
  state.clearImage = true;
  $('#ed-file').value = '';
  setPreview(null);
});

/** Redimensiona fotos del celular (a máx. 800 px, WEBP/JPEG) antes de subirlas. */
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

$('#ed-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const err = $('#ed-err');
  const data = {
    code: $('#ed-code').value.trim().toUpperCase(),
    name: $('#ed-name').value.trim(),
    description: $('#ed-desc').value.trim(),
    unit: $('#ed-unit').value,
    quantity: parseQty($('#ed-qty').value),
  };
  if (!data.code) return (err.textContent = 'El código es obligatorio.');
  if (!data.name) return (err.textContent = 'El nombre es obligatorio.');
  if (Number.isNaN(data.quantity)) return (err.textContent = 'Ingresa una cantidad válida (ej. 12 o 12.5).');
  err.textContent = '';

  const btn = $('#ed-save');
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  const editing = state.editing;
  const oldUrl = editing?.image_url || null;
  let uploaded = null;
  try {
    if (state.newImage) uploaded = await api.uploadSupplyImage(state.newImage, state.branchId);
    if (uploaded) data.image_url = uploaded;
    else if (state.clearImage) data.image_url = null;
    if (data.quantity > 0) data.out_of_stock = false;

    if (editing) {
      await flush(editing.id);
      const row = await api.updateSupply(editing.id, data);
      Object.assign(findItem(editing.id) || {}, row);
    } else {
      const row = await api.createSupply({ ...data, branch_id: state.branchId });
      if (!findItem(row.id)) state.items.push(row);
    }
    if (oldUrl && (uploaded || state.clearImage)) api.removeSupplyImage(oldUrl).catch(() => {});
    state.items.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    closeEditor();
    renderList();
    toast(editing ? 'Cambios guardados' : 'Insumo añadido');
  } catch (e) {
    if (uploaded) api.removeSupplyImage(uploaded).catch(() => {});
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar';
  }
});

$('#ed-delete').addEventListener('click', async () => {
  const item = state.editing;
  if (!item || !confirm(`¿Eliminar “${item.name}” del inventario? Esta acción no se puede deshacer.`)) return;
  try {
    clearTimeout(pending.get(item.id)?.timer);
    pending.delete(item.id);
    await api.deleteSupply(item.id, item.image_url);
    state.items = state.items.filter((i) => i.id !== item.id);
    closeEditor();
    renderList();
    toast('Insumo eliminado');
  } catch (e) {
    $('#ed-err').textContent = e.message;
  }
});

// No perder toques pendientes si se cierra o se oculta la pestaña.
document.addEventListener('visibilitychange', () => { if (document.hidden) flushAll(); });

boot();
