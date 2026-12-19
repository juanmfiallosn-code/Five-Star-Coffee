// Compras: lista sugerida (stock bajo / agotado, por proveedor) y pedidos a
// proveedores (crear → recibir total o parcial → entra al inventario).
import * as api from './supabase-service.js';
import { $, $$, el, button, norm, fmt, money, parseNum, toast, isoDate, fmtDate, fmtDateTime, wireDialog } from './ui.js';
import {
  state, emit, onChange, findItem, upsertItem, unitOf, unitLabel, qtyText, stockStatus, suggestedOrder, branchName, STOCK_LABEL,
} from './state.js';
import { wireExportMenu } from './export.js';
import { flushAll } from './inventory.js';
import { menuButton } from './fx.js';

const overrides = new Map(); // id -> cantidad a pedir editada por el usuario
const NO_SUPPLIER = 'Sin proveedor asignado';
const STATUS = {
  pendiente: { label: 'En camino', cls: 'warn' },
  parcial:   { label: 'Recibido en parte', cls: 'warn' },
  recibido:  { label: 'Recibido', cls: 'ok' },
  cancelado: { label: 'Cancelado', cls: 'no' },
};
const FILTERS = { open: 'Abiertos', recibido: 'Recibidos', cancelado: 'Cancelados', all: 'Todos' };

let seg = 'suggested';
let orders = [];
let ordersLoaded = false;
let ordersBranch = null;
let orderFilter = 'open';
let receiving = null; // pedido que se está recibiendo

const isOpen = (o) => o.status === 'pendiente' || o.status === 'parcial';
const pendingQty = (li) => Math.max(0, Number(li.qty_ordered) - Number(li.qty_received));

/** supply_id -> pedido abierto que ya lo incluye (para no pedirlo dos veces). */
function inFlight() {
  const map = new Map();
  for (const o of orders) {
    if (!isOpen(o)) continue;
    for (const li of o.items) if (li.supply_id && pendingQty(li) > 0) map.set(li.supply_id, o);
  }
  return map;
}

function orderQty(i) {
  return overrides.has(i.id) ? overrides.get(i.id) : suggestedOrder(i);
}

/** [{ supplier, lines: [{ item, qty, cost }], total }] ordenado por proveedor. */
function buildGroups() {
  const flying = inFlight();
  const groups = new Map();
  for (const i of state.items) {
    if (stockStatus(i) === 'ok' || flying.has(i.id)) continue;
    const key = i.supplier?.trim() || NO_SUPPLIER;
    if (!groups.has(key)) groups.set(key, { supplier: key, lines: [], total: 0 });
    const qty = orderQty(i);
    const cost = qty * Number(i.unit_cost || 0);
    const g = groups.get(key);
    g.lines.push({ item: i, qty, cost });
    g.total += cost;
  }
  return [...groups.values()]
    .map((g) => ({ ...g, lines: g.lines.sort((a, b) => a.item.name.localeCompare(b.item.name, 'es')) }))
    .sort((a, b) => (a.supplier === NO_SUPPLIER) - (b.supplier === NO_SUPPLIER) || a.supplier.localeCompare(b.supplier, 'es'));
}

/* =========================================================
   Render
   ========================================================= */
export function renderPurchases() {
  if (state.branchId !== ordersBranch) {
    orders = [];
    ordersLoaded = false;
  }
  if (!ordersLoaded) loadOrders();
  setSeg(seg, false);
  renderCounts();
  if (seg === 'suggested') renderSuggested();
  else renderOrders();
}

function setSeg(s, render = true) {
  seg = s;
  $$('#po-seg button').forEach((b) => {
    b.classList.toggle('on', b.dataset.seg === s);
    b.setAttribute('aria-pressed', String(b.dataset.seg === s));
  });
  $('#po-suggested').hidden = s !== 'suggested';
  $('#po-orders').hidden = s !== 'orders';
  if (render) renderPurchases();
}

function renderCounts() {
  const toOrder = buildGroups().reduce((a, g) => a + g.lines.length, 0);
  const open = orders.filter(isOpen).length;
  $('#po-count-s').textContent = toOrder ? String(toOrder) : '';
  $('#po-count-o').textContent = open ? String(open) : '';
}

async function loadOrders() {
  const branch = state.branchId;
  ordersBranch = branch;
  ordersLoaded = true;
  if (!branch) return;
  try {
    const data = await api.listOrders(branch);
    if (branch !== state.branchId) return;
    orders = data;
  } catch (e) {
    orders = [];
    toast(e.message, 'error');
  }
  if (state.view === 'purchases') renderPurchases();
}

/* ---------- Por pedir ---------- */
function renderSuggested() {
  // No redibujar mientras el usuario escribe una cantidad.
  if (document.activeElement?.closest?.('#po-list input')) return;
  const groups = buildGroups();
  const list = $('#po-list');
  list.textContent = '';
  const total = groups.reduce((a, g) => a + g.total, 0);
  const lines = groups.reduce((a, g) => a + g.lines.length, 0);
  const out = groups.reduce((a, g) => a + g.lines.filter((l) => stockStatus(l.item) === 'out').length, 0);

  const sum = $('#po-summary');
  sum.textContent = '';
  const kpi = (label, value, cls = '') => {
    const k = el('div', `kpi ${cls}`);
    k.append(el('span', 'kpi-label', label), el('strong', null, value));
    sum.appendChild(k);
  };
  kpi('Costo estimado', money(total), 'kpi-value');
  kpi('Insumos a pedir', String(lines));
  kpi('Agotados', String(out), out ? 'kpi-btn bad' : 'kpi-btn zero');
  kpi('Proveedores', String(groups.length));

  // Insumos que ya están en un pedido abierto.
  const flying = inFlight();
  const strip = $('#po-inflight');
  strip.textContent = '';
  const waiting = state.items.filter((i) => stockStatus(i) !== 'ok' && flying.has(i.id));
  strip.hidden = waiting.length === 0;
  if (waiting.length) {
    strip.append(`🚚 ${waiting.length} insumo${waiting.length > 1 ? 's' : ''} ya ${waiting.length > 1 ? 'están' : 'está'} en pedidos en camino. `);
    strip.appendChild(button('Ver pedidos →', 'link', () => setSeg('orders')));
  }

  if (!groups.length) {
    list.appendChild(el('div', 'empty', waiting.length
      ? '✓ Todo lo que falta ya está pedido.'
      : '✓ Todo en orden: ningún insumo está en stock bajo ni agotado.'));
    return;
  }
  for (const g of groups) {
    const box = el('section', 'po-group');
    const head = el('div', 'po-head');
    const title = el('div');
    title.append(el('h3', null, g.supplier), el('div', 'sub', `${g.lines.length} insumo${g.lines.length > 1 ? 's' : ''} · ${money(g.total)}`));
    const acts = el('div', 'po-head-acts');
    acts.append(
      button('📋 Copiar', null, () => copyText(orderText(g.supplier, g.lines.map((l) => ({ name: l.item.name, code: l.item.code, qty: l.qty, unit: l.item.unit })), g.total))),
      button('Crear pedido', 'pri', (ev) => createOrder(g, ev.currentTarget)),
    );
    head.append(title, acts);
    box.appendChild(head);

    for (const { item: i, qty, cost } of g.lines) {
      const st = stockStatus(i);
      const row = el('div', 'po-row');
      const info = el('div', 'info');
      const name = el('strong', null, `${i.name} `);
      name.appendChild(el('span', `badge ${st === 'out' ? 'bad' : 'warn'}`, STOCK_LABEL[st]));
      info.append(
        name,
        el('span', null, `Hay ${qtyText(i.quantity, i.unit)} · mínimo ${qtyText(i.min_stock, i.unit)}`
          + (Number(i.unit_cost) ? ` · ${money(i.unit_cost)} / ${unitOf(i.unit).short}` : ' · sin costo')),
      );
      const order = el('div', 'po-order');
      const input = el('input');
      input.inputMode = 'decimal';
      input.value = String(qty);
      input.setAttribute('aria-label', `Cantidad a pedir de ${i.name}`);
      const costEl = el('span', 'cost', money(cost));
      input.addEventListener('input', () => {
        const n = parseNum(input.value);
        if (Number.isNaN(n)) return;
        overrides.set(i.id, n);
        costEl.textContent = money(n * Number(i.unit_cost || 0));
      });
      input.addEventListener('change', () => renderPurchases());
      order.append(el('span', 'muted', 'Pedir'), input, el('span', 'unit muted', unitOf(i.unit).short), costEl);
      row.append(info, order);
      box.appendChild(row);
    }
    list.appendChild(box);
  }
}

async function createOrder(g, btn) {
  const items = g.lines.filter((l) => l.qty > 0)
    .map((l) => ({ supply_id: l.item.id, qty: l.qty, unit_cost: Number(l.item.unit_cost || 0) }));
  if (!items.length) return toast('Todas las cantidades están en 0.', 'error');
  btn.disabled = true;
  try {
    const supplier = g.supplier === NO_SUPPLIER ? '' : g.supplier;
    const res = await api.createOrder(state.branchId, supplier, items);
    for (const l of g.lines) overrides.delete(l.item.id);
    await loadOrders();
    toast(`Pedido #${res.number} creado · ${money(res.total)}. Cópialo y envíalo al proveedor.`);
    orderFilter = 'open';
    setSeg('orders');
  } catch (e) {
    toast(e.message, 'error');
    btn.disabled = false;
  }
}

/* ---------- Pedidos ---------- */
function renderOrders() {
  const chips = $('#po-filter');
  chips.textContent = '';
  for (const [key, label] of Object.entries(FILTERS)) {
    const n = key === 'all' ? orders.length : key === 'open' ? orders.filter(isOpen).length : orders.filter((o) => o.status === key).length;
    const b = button(label, orderFilter === key ? 'on' : '', () => { orderFilter = key; renderOrders(); });
    b.setAttribute('aria-pressed', String(orderFilter === key));
    b.appendChild(el('span', 'count', `(${n})`));
    chips.appendChild(b);
  }
  const box = $('#po-orders-list');
  box.textContent = '';
  const list = orders.filter((o) => orderFilter === 'all' || (orderFilter === 'open' ? isOpen(o) : o.status === orderFilter));
  if (!list.length) {
    box.appendChild(el('div', 'empty', orderFilter === 'open'
      ? 'No hay pedidos en camino. Créalos desde “Por pedir”.'
      : 'No hay pedidos aquí.'));
    return;
  }
  for (const o of list) box.appendChild(orderCard(o));
}

function orderCard(o) {
  const st = STATUS[o.status];
  const card = el('article', `order-card st-${o.status}`);
  const head = el('div', 'order-head');
  const title = el('div');
  const h = el('h3', null, `#${o.number} · ${o.supplier || NO_SUPPLIER}`);
  title.append(h, el('div', 'sub', `${fmtDateTime(o.created_at)}${o.created_by ? ` · ${o.created_by}` : ''}`));
  head.append(title, el('span', `badge ${st.cls}`, st.label));
  card.appendChild(head);

  const ul = el('ul', 'order-lines');
  for (const li of o.items) {
    const done = Number(li.qty_received);
    const row = el('li');
    row.append(el('span', null, li.supply_name),
      el('span', 'muted', o.status === 'pendiente'
        ? `${fmt(li.qty_ordered)} ${unitOf(li.unit).short}`
        : `${fmt(done)} de ${fmt(li.qty_ordered)} ${unitOf(li.unit).short}`));
    ul.appendChild(row);
  }
  card.appendChild(ul);

  const foot = el('div', 'order-foot');
  const total = el('div', 'order-total');
  total.append(el('strong', null, money(o.status === 'recibido' || o.status === 'parcial' ? o.total_received : o.total_est)),
    el('span', 'muted', o.status === 'recibido' || o.status === 'parcial' ? 'recibido' : 'estimado'));
  const acts = el('div', 'card-btns');
  const copy = () => copyText(orderText(o.supplier || NO_SUPPLIER,
    o.items.map((li) => ({ name: li.supply_name, code: li.supply_code, qty: Number(li.qty_ordered), unit: li.unit })),
    Number(o.total_est), o.number));
  if (isOpen(o)) {
    acts.appendChild(menuButton('⋯', [
      { label: '📋 Copiar para el proveedor', onClick: copy },
      { label: '✕ Cancelar pedido', danger: true, onClick: () => cancelOrder(o) },
    ], { ariaLabel: `Más opciones del pedido #${o.number}` }));
    acts.appendChild(button('Recibir', 'pri', () => openReceive(o)));
  } else {
    acts.appendChild(button('📋 Copiar', null, copy));
  }
  foot.append(total, acts);
  card.appendChild(foot);
  return card;
}

async function cancelOrder(o) {
  if (!confirm(`¿Cancelar el pedido #${o.number} a ${o.supplier || 'proveedor'}? Lo ya recibido se mantiene en el inventario.`)) return;
  try {
    await api.cancelOrder(o.id);
    await loadOrders();
    toast(`Pedido #${o.number} cancelado`);
  } catch (e) {
    toast(e.message, 'error');
  }
}

/* ---------- Recibir pedido ---------- */
const dlg = $('#po-dlg');
const closeReceive = wireDialog(dlg);

function openReceive(o) {
  receiving = o;
  $('#po-title').textContent = `Recibir pedido #${o.number}`;
  $('#po-sub').textContent = `${o.supplier || NO_SUPPLIER} · creado ${fmtDate(o.created_at)}`;
  $('#po-close').checked = false;
  $('#po-err').textContent = '';
  const box = $('#po-lines');
  box.textContent = '';
  for (const li of o.items) {
    const left = pendingQty(li);
    const row = el('div', `rcv-row${left <= 0 ? ' done' : ''}`);
    row.dataset.id = li.id;
    const info = el('div', 'info');
    info.append(el('strong', null, li.supply_name),
      el('span', 'muted', left <= 0 ? '✓ Ya recibido completo'
        : `Pedido ${fmt(li.qty_ordered)} ${unitOf(li.unit).short}${Number(li.qty_received) ? ` · ya llegó ${fmt(li.qty_received)}` : ''}`));
    const fields = el('div', 'rcv-fields');
    const qty = el('input');
    qty.inputMode = 'decimal';
    qty.value = left > 0 ? String(left) : '0';
    qty.disabled = left <= 0 || !li.supply_id;
    qty.dataset.role = 'qty';
    qty.setAttribute('aria-label', `Cantidad recibida de ${li.supply_name}`);
    const cost = el('input');
    cost.inputMode = 'decimal';
    cost.value = String(Number(li.unit_cost_paid ?? li.unit_cost_est));
    cost.disabled = qty.disabled;
    cost.dataset.role = 'cost';
    cost.setAttribute('aria-label', `Precio pagado por ${unitLabel(li.unit, 1)} de ${li.supply_name}`);
    const lab = (text, input) => { const l = el('label', null, text); l.appendChild(input); return l; };
    fields.append(lab(`Llegó (${unitOf(li.unit).short})`, qty), lab('Precio (L)', cost));
    if (!li.supply_id) info.appendChild(el('span', 'hint', 'Este insumo ya no existe en el inventario.'));
    row.append(info, fields);
    box.appendChild(row);
  }
  updateReceivePreview();
  dlg.showModal();
}

function readReceive() {
  return [...$('#po-lines').children].map((row) => ({
    li: receiving.items.find((x) => String(x.id) === row.dataset.id),
    qty: parseNum(row.querySelector('[data-role="qty"]').value || '0'),
    cost: parseNum(row.querySelector('[data-role="cost"]').value),
  }));
}

function updateReceivePreview() {
  const box = $('#po-preview');
  box.textContent = '';
  if (!receiving) return;
  const lines = readReceive().filter((l) => l.qty > 0 && !Number.isNaN(l.cost));
  const total = lines.reduce((a, l) => a + l.qty * l.cost, 0);
  box.appendChild(el('div', 'gain', `Total recibido: ${money(total)}`));
  // Avisos de precio: subió respecto al costo actual del insumo.
  for (const l of lines) {
    const s = l.li.supply_id && findItem(l.li.supply_id);
    if (!s || !Number(s.unit_cost)) continue;
    const change = ((l.cost - Number(s.unit_cost)) / Number(s.unit_cost)) * 100;
    if (Math.abs(change) >= 5) {
      box.appendChild(el('div', change > 0 ? 'loss small' : 'hint',
        `${s.name}: ${change > 0 ? '↑' : '↓'} ${fmt(Math.abs(change), 0)} % vs. costo actual (${money(s.unit_cost)})`));
    }
  }
  const short = readReceive().some((l) => l.qty < pendingQty(l.li));
  $('#po-close').parentElement.hidden = !short;
}

async function submitReceive(ev) {
  ev.preventDefault();
  const err = $('#po-err');
  const lines = readReceive();
  if (lines.some((l) => Number.isNaN(l.qty))) return (err.textContent = 'Revisa las cantidades: hay una que no es válida.');
  if (lines.some((l) => l.qty > 0 && Number.isNaN(l.cost))) return (err.textContent = 'Revisa los precios: hay uno que no es válido.');
  const items = lines.filter((l) => l.qty > 0).map((l) => ({ item_id: l.li.id, qty: l.qty, unit_cost: l.cost }));
  const close = $('#po-close').checked;
  if (!items.length && !close) return (err.textContent = 'Escribe al menos una cantidad recibida.');
  err.textContent = '';
  const btn = $('#po-save');
  btn.disabled = true;
  try {
    await flushAll();
    const res = await api.receiveOrder(receiving.id, items, close);
    for (const row of res.supplies || []) upsertItem(row);
    closeReceive();
    emit('items');
    emit('movement');
    await loadOrders();
    toast(`Pedido #${res.number}: ${res.status === 'recibido' ? 'recibido' : 'recibido en parte'} · ${money(res.total)} ingresados`);
    if (res.warnings?.length) toast(res.warnings.join(' '), 'error');
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

/* ---------- Texto para WhatsApp / correo ---------- */
function orderText(supplier, lines, total, number = null) {
  return [
    `Pedido${number ? ` #${number}` : ''} · Five Star Coffee · ${branchName()} · ${fmtDate(isoDate())}`,
    `Proveedor: ${supplier}`,
    '',
    ...lines.map((l) => `• ${l.name} (${l.code}): ${fmt(l.qty)} ${unitLabel(l.unit, l.qty)}`),
    '',
    `Total estimado: ${money(total)}`,
  ].join('\n');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Pedido copiado: pégalo en WhatsApp o correo');
  } catch {
    toast('No se pudo copiar el pedido.', 'error');
  }
}

/* ---------- Exportación ---------- */
function purchasesReport() {
  if (seg === 'orders') return ordersReport();
  const groups = buildGroups();
  const rows = [];
  let total = 0;
  for (const g of groups) {
    rows.push({ _style: 'group', supplier: g.supplier });
    for (const { item: i, qty, cost } of g.lines) {
      rows.push({
        supplier: g.supplier, code: i.code, name: i.name, status: STOCK_LABEL[stockStatus(i)],
        current: Number(i.quantity), min: Number(i.min_stock), order: qty, unit: unitOf(i.unit).short,
        unitCost: Number(i.unit_cost || 0), cost,
      });
    }
    rows.push({ _style: 'subtotal', name: `Subtotal ${g.supplier}`, cost: g.total });
    total += g.total;
  }
  if (rows.length) rows.push({ _style: 'total', name: 'TOTAL ESTIMADO DEL PEDIDO', cost: total });
  return {
    title: 'Lista de compras sugerida',
    subtitle: `Sucursal: ${branchName()} · Insumos con stock bajo o agotados`,
    filename: `compras-${norm(branchName()).replace(/\W+/g, '-')}`,
    columns: [
      { key: 'supplier', label: 'Proveedor' }, { key: 'code', label: 'Código' }, { key: 'name', label: 'Insumo' },
      { key: 'status', label: 'Estado' }, { key: 'current', label: 'Actual', type: 'num' },
      { key: 'min', label: 'Mínimo', type: 'num' }, { key: 'order', label: 'Pedir', type: 'num' },
      { key: 'unit', label: 'Unidad' }, { key: 'unitCost', label: 'Costo unit.', type: 'money' },
      { key: 'cost', label: 'Costo estimado', type: 'money' },
    ],
    rows,
  };
}

function ordersReport() {
  const list = orders.filter((o) => orderFilter === 'all' || (orderFilter === 'open' ? isOpen(o) : o.status === orderFilter));
  const rows = [];
  for (const o of list) {
    rows.push({ _style: 'group', order: `#${o.number} · ${o.supplier || NO_SUPPLIER} · ${STATUS[o.status].label}` });
    for (const li of o.items) {
      rows.push({
        order: `#${o.number}`, date: fmtDate(o.created_at), supplier: o.supplier, name: li.supply_name,
        ordered: Number(li.qty_ordered), received: Number(li.qty_received), unit: unitOf(li.unit).short,
        cost: Number(li.unit_cost_paid ?? li.unit_cost_est), total: Number(li.qty_received || li.qty_ordered) * Number(li.unit_cost_paid ?? li.unit_cost_est),
      });
    }
  }
  return {
    title: 'Pedidos a proveedores',
    subtitle: `Sucursal: ${branchName()} · ${FILTERS[orderFilter]}`,
    filename: `pedidos-${norm(branchName()).replace(/\W+/g, '-')}`,
    columns: [
      { key: 'order', label: 'Pedido' }, { key: 'date', label: 'Fecha' }, { key: 'supplier', label: 'Proveedor' },
      { key: 'name', label: 'Insumo' }, { key: 'ordered', label: 'Pedido', type: 'num' },
      { key: 'received', label: 'Recibido', type: 'num' }, { key: 'unit', label: 'Unidad' },
      { key: 'cost', label: 'Precio', type: 'money' }, { key: 'total', label: 'Total', type: 'money' },
    ],
    rows,
  };
}

export function initPurchases() {
  wireExportMenu($('.export[data-scope="purchases"]'), purchasesReport, (e) => toast(e.message, 'error'));
  $$('#po-seg button').forEach((b) => b.addEventListener('click', () => setSeg(b.dataset.seg)));
  $('#po-form').addEventListener('submit', submitReceive);
  $('#po-lines').addEventListener('input', updateReceivePreview);
  onChange(({ type }) => {
    if (type === 'branch') { overrides.clear(); orders = []; ordersLoaded = false; }
    if (['item', 'items', 'branch'].includes(type) && state.view === 'purchases') renderPurchases();
  });
}
