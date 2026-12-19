// =========================================================
// Five Star Coffee · Inventario de insumos
// Arranque, sesión, sucursales, tiempo real y pestañas.
// Cada pestaña vive en su propio módulo (inventory, sales-view,
// purchases-view, reports-view, movements-view). Lo que cada
// persona ve depende de su rol (barista, encargado, administrador).
// =========================================================
import { isConfigured } from './config.js';
import * as api from './supabase-service.js';
import { $, $$, el, toast } from './ui.js';
import { state, emit, can, roleLabel } from './state.js';
import { initInventory, renderInventory, flushAll, hasPending, resetInventoryFilters } from './inventory.js';
import { initMovementModal } from './movement-modal.js';
import { initSales, renderSales, loadRecipes } from './sales-view.js';
import { initMovements, showMovements } from './movements-view.js';
import { initPurchases, renderPurchases } from './purchases-view.js';
import { initReports, renderReports } from './reports-view.js';
import { initCount } from './count-view.js';
import { initSettings, openSettings, shareDigest } from './settings.js';
import { initFx, closeMenu } from './fx.js';
import { initPurge } from './purge.js';
import { initIdle, startIdle, stopIdle, isSessionFresh, forgetActivity, takeLogoutReason, IDLE_MINUTES } from './idle.js';

const BRANCH_KEY = 'fsc.branch';
const VIEW_KEY = 'fsc.view';
let unsubscribe = null;

function show(view) {
  for (const v of ['config', 'login', 'noaccess', 'app']) $(`#${v}-view`).hidden = v !== view;
}

/* =========================================================
   Arranque y sesión
   ========================================================= */
async function boot() {
  if (!isConfigured || !api.supabase) return show('config');
  initInventory();
  initMovementModal();
  initSales();
  initMovements();
  initPurchases();
  initReports();
  initCount();
  initSettings();
  initPurge();
  initFx();
  initIdle();
  setView(localStorage.getItem(VIEW_KEY) || 'inventory', false);

  api.onAuthChange((session) => {
    state.session = session;
    route();
  });
  try {
    state.session = await api.getSession();
  } catch {
    state.session = null;
  }
  route();
}

let routedUser; // usuario para el que ya se mostró la vista (evita cargar dos veces)
let justLoggedIn = false; // la sesión viene del formulario (no de una visita anterior)
async function route() {
  const uid = state.session?.user?.id || null;
  if (uid === routedUser) return;
  // Sesión guardada de una visita anterior, pero pasaron más de 30 min sin actividad.
  if (state.session && !justLoggedIn && !isSessionFresh()) {
    routedUser = undefined;
    sessionStorage.setItem('fsc.logoutReason', 'idle');
    state.session = null;
    api.signOut();
    return route();
  }
  justLoggedIn = false;
  routedUser = uid;
  if (!state.session) {
    stopIdle();
    unsubscribe?.();
    unsubscribe = null;
    state.items = [];
    state.recipes = [];
    state.staff = null;
    applyRole();
    show('login');
    if (takeLogoutReason() === 'idle') {
      $('#l-err').textContent = `Se cerró la sesión después de ${IDLE_MINUTES} minutos sin actividad. Vuelve a entrar.`;
    }
    $('#l-mail').focus();
    return;
  }
  startIdle(logout, { fresh: true });
  try {
    state.staff = await api.getMyStaff();
  } catch (e) {
    state.staff = null;
    toast(e.message, 'error');
  }
  if (uid !== routedUser) return; // la sesión cambió mientras tanto
  applyRole();
  const email = state.session.user.email || '';
  if (!state.staff) {
    $('#noaccess-mail').textContent = email;
    return show('noaccess');
  }
  if (state.staff.legacy) toast('Ejecuta la migración 004 en Supabase para activar los roles del equipo.', 'error');
  show('app');
  $('#user-mail').textContent = state.staff.name || email;
  $('#user-email').textContent = state.staff.name ? email : '';
  $('#user-avatar').textContent = (state.staff.name || email || '?').trim().charAt(0).toUpperCase();
  $('#user-role').textContent = roleLabel(state.staff.role);
  setView(state.view, false);
  loadBranches();
  loadRecipes();
}

/** Clases en <body> que muestran u ocultan lo que cada rol puede usar ([data-min]). */
function applyRole() {
  const b = document.body;
  b.classList.toggle('can-encargado', can('encargado'));
  b.classList.toggle('can-admin', can('admin'));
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
    justLoggedIn = true;
    await api.signIn(email, pass);
    $('#l-pass').value = '';
  } catch (e) {
    justLoggedIn = false;
    $('#l-err').textContent = e.message;
  } finally {
    btn.disabled = false;
  }
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function logout() {
  stopIdle();
  forgetActivity();
  // Mostrar la pantalla de entrada de inmediato, sin esperar al servidor: al despertar
  // el teléfono o la computadora la conexión puede tardar minutos en responder.
  state.session = null;
  route();
  // En segundo plano: guardar lo pendiente (el cliente aún tiene la sesión en memoria)
  // y luego cerrar la sesión en Supabase.
  await Promise.race([flushAll().catch(() => {}), wait(8000)]);
  try { await api.signOut(); } catch { /* sin conexión: la cookie vencida impide volver a entrar */ }
}
$('#logout').addEventListener('click', logout);
$('#noaccess-logout').addEventListener('click', logout);
$('#settings-btn').addEventListener('click', () => { closeMenu($('.user-menu'), false); openSettings(); });
$('#digest-btn').addEventListener('click', () => { closeMenu($('.export.more')); shareDigest(state.branchId); });

/* =========================================================
   Pestañas
   ========================================================= */
const VIEW_ROLE = { purchases: 'encargado', reports: 'encargado' };

export function setView(view, render = true) {
  if (!$(`#view-${view}`)) view = 'inventory';
  if (VIEW_ROLE[view] && state.staff && !can(VIEW_ROLE[view])) view = 'inventory';
  state.view = view;
  localStorage.setItem(VIEW_KEY, view);
  $$('.tabs [data-view]').forEach((b) => {
    b.classList.toggle('on', b.dataset.view === view);
    b.setAttribute('aria-selected', String(b.dataset.view === view));
  });
  $$('.view').forEach((s) => (s.hidden = s.id !== `view-${view}`));
  // El botón flotante “+ Añadir insumo” solo tiene sentido en Inventario.
  $('#add-btn').hidden = view !== 'inventory';
  if (render) {
    window.scrollTo({ top: 0 });
    renderView();
  }
}

function renderView() {
  if (state.view === 'inventory') renderInventory();
  if (state.view === 'sales') renderSales();
  if (state.view === 'movements') showMovements();
  if (state.view === 'purchases') renderPurchases();
  if (state.view === 'reports') renderReports();
}

$$('.tabs [data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
$('#alert-go').addEventListener('click', () => setView('purchases'));

/* =========================================================
   Sucursales
   ========================================================= */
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
  if (!state.branches.length) {
    const none = el('option', null, can('admin') ? 'Sin sucursales' : 'Sin sucursales asignadas');
    none.value = '';
    sel.appendChild(none);
  }
  if (!can('admin')) {
    sel.value = selectedId || '';
    return;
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
  sel.value = selectedId || '';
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
        ? `Se borrarán también sus ${n} insumo${n === 1 ? '' : 's'}, sus fotos y su historial de movimientos. `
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
  unsubscribe?.();
  unsubscribe = null;
  const changed = state.branchId !== id;
  state.branchId = id;
  state.items = [];
  if (changed) resetInventoryFilters();
  $('#add-btn').disabled = !id;
  $('#waste-btn').disabled = !id;
  $('.export.more summary').toggleAttribute('aria-disabled', !id);
  emit('branch');
  if (!id) {
    $('#loading').hidden = true;
    return renderView();
  }
  localStorage.setItem(BRANCH_KEY, id);
  $('#loading').hidden = false;
  $('#list').textContent = '';
  try {
    const rows = await api.listSupplies(id);
    if (seq !== loadSeq) return; // hubo otra carga (o cambio de sucursal) mientras tanto
    state.items = rows;
    unsubscribe = api.subscribeToSupplies(id, onRemoteChange);
  } catch (e) {
    toast(e.message, 'error');
  }
  $('#loading').hidden = true;
  emit('items');
  renderView();
}

/** Cambios hechos desde otro dispositivo (Supabase Realtime). */
function onRemoteChange(type, row, old) {
  if (type === 'DELETE') {
    state.items = state.items.filter((i) => i.id !== old.id);
    return emit('items');
  }
  if (!row || row.branch_id !== state.branchId || hasPending(row.id)) return;
  const idx = state.items.findIndex((i) => i.id === row.id);
  if (idx >= 0) {
    state.items[idx] = { ...state.items[idx], ...row };
    emit('item', row.id);
  } else {
    state.items.push(row);
    state.items.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    emit('items');
  }
}

// No perder toques pendientes si se cierra o se oculta la pestaña.
document.addEventListener('visibilitychange', () => { if (document.hidden) flushAll(); });

boot();
