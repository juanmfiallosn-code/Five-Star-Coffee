// Vista de historial de movimientos (kardex) de la sucursal.
import { REASONS } from './config.js';
import * as api from './supabase-service.js';
import { $, el, norm, fmt, money, setOptions, toast, isoDate, fmtDateTime } from './ui.js';
import { state, onChange, unitOf, branchName } from './state.js';
import { wireExportMenu } from './export.js';
import { openPurge, dayLabel } from './purge.js';

let rows = [];
let loadSeq = 0;
let dirty = true; // hay que recargar al volver a la pestaña

/** Convierte YYYY-MM-DD local a ISO (inicio de ese día en la hora local). */
const dayStart = (d) => new Date(`${d}T00:00:00`).toISOString();
const nextDay = (d) => {
  const x = new Date(`${d}T00:00:00`);
  x.setDate(x.getDate() + 1);
  return x.toISOString();
};

export async function showMovements(force = false) {
  if (!state.branchId) { rows = []; return render(); }
  if (!dirty && !force) return render();
  const seq = ++loadSeq;
  const from = $('#m-from').value;
  const to = $('#m-to').value;
  $('#m-refresh').disabled = true;
  try {
    const data = await api.listMovements(state.branchId, {
      from: from ? dayStart(from) : null,
      to: to ? nextDay(to) : null,
      reason: $('#m-reason').value || null,
    });
    if (seq !== loadSeq) return;
    rows = data;
    dirty = false;
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    $('#m-refresh').disabled = false;
  }
  render();
}

function userCell(email) {
  const td = el('td', 'user');
  const span = el('span', null, email || '—');
  span.title = email || '';
  td.appendChild(span);
  return td;
}

function filtered() {
  const q = norm($('#m-q').value.trim());
  return q ? rows.filter((r) => norm(r.supply_name).includes(q) || norm(r.supply_code).includes(q)) : rows;
}

function render() {
  const list = filtered();
  const body = $('#m-table tbody');
  body.textContent = '';
  for (const r of list) {
    const tr = el('tr');
    const d = Number(r.delta);
    const unit = unitOf(r.unit).short;
    const name = el('td');
    name.append(el('span', 'code', r.supply_code), document.createTextNode(` ${r.supply_name}`));
    const reason = el('td');
    reason.appendChild(el('span', `reason r-${r.reason}`, REASONS[r.reason] || r.reason));
    tr.append(
      el('td', null, fmtDateTime(r.created_at)),
      userCell(r.user_email),
      name,
      el('td', `r ${d > 0 ? 'pos' : 'neg'}`, `${d > 0 ? '+' : '−'}${fmt(Math.abs(d))} ${unit}`),
      el('td', 'r', `${fmt(r.stock_after)} ${unit}`),
      reason,
      el('td', 'r', Number(r.cost) ? money(r.cost) : '—'),
      el('td', null, r.note || ''),
    );
    tr.lastChild.title = r.note || '';
    body.appendChild(tr);
  }
  $('#m-empty').hidden = list.length > 0;
  $('#m-table').parentElement.hidden = list.length === 0;
  renderSummary(list);
}

function renderSummary(list) {
  const sum = (reason) => list.filter((r) => r.reason === reason).reduce((a, r) => a + Number(r.cost || 0), 0);
  const box = $('#m-summary');
  box.textContent = '';
  const kpi = (label, value, cls = '') => {
    const k = el('div', `kpi ${cls}`);
    k.append(el('span', 'kpi-label', label), el('strong', null, value));
    box.appendChild(k);
  };
  kpi('Movimientos', String(list.length));
  kpi('Compras', money(sum('compra')));
  kpi('Consumo por ventas', money(sum('venta')));
  kpi('Pérdida por merma', money(sum('merma')), 'kpi-btn bad');
  if (rows.length >= 2000) kpi('Aviso', 'Máx. 2000: acota las fechas');
}

function movementsReport() {
  const list = filtered();
  const totals = { merma: 0, compra: 0, venta: 0 };
  for (const r of list) if (totals[r.reason] != null) totals[r.reason] += Number(r.cost || 0);
  const out = list.map((r) => ({
    date: fmtDateTime(r.created_at),
    user: r.user_email || '',
    code: r.supply_code,
    name: r.supply_name,
    delta: Number(r.delta),
    unit: unitOf(r.unit).short,
    after: Number(r.stock_after),
    reason: REASONS[r.reason] || r.reason,
    cost: Number(r.cost || 0),
    note: r.note || '',
  }));
  out.push(
    { _style: 'subtotal', name: 'Total compras', cost: totals.compra },
    { _style: 'subtotal', name: 'Total consumo por ventas', cost: totals.venta },
    { _style: 'total', name: 'Total pérdida por merma', cost: totals.merma },
  );
  const from = $('#m-from').value;
  const to = $('#m-to').value;
  const reason = $('#m-reason').value;
  return {
    title: 'Historial de movimientos',
    subtitle: `Sucursal: ${branchName()} · ${from || 'inicio'} a ${to || 'hoy'}${reason ? ` · Motivo: ${REASONS[reason]}` : ''}`,
    filename: `movimientos-${norm(branchName()).replace(/\W+/g, '-')}`,
    columns: [
      { key: 'date', label: 'Fecha y hora' }, { key: 'user', label: 'Usuario' }, { key: 'code', label: 'Código' },
      { key: 'name', label: 'Insumo' }, { key: 'delta', label: 'Cantidad', type: 'signed' }, { key: 'unit', label: 'Unidad' },
      { key: 'after', label: 'Stock resultante', type: 'num' }, { key: 'reason', label: 'Motivo' },
      { key: 'cost', label: 'Costo', type: 'money' }, { key: 'note', label: 'Detalle' },
    ],
    rows: list.length ? out : [],
  };
}

export function initMovements() {
  setOptions($('#m-reason'), [{ value: '', label: 'Todos' }, ...Object.entries(REASONS).map(([value, label]) => ({ value, label }))]);
  $('#m-from').value = isoDate(-7);
  $('#m-to').value = isoDate(0);
  for (const id of ['#m-from', '#m-to', '#m-reason']) $(id).addEventListener('change', () => showMovements(true));
  $('#m-q').addEventListener('input', render);
  $('#m-refresh').addEventListener('click', () => showMovements(true));
  wireExportMenu($('.export[data-scope="movements"]'), movementsReport, (e) => toast(e.message, 'error'));
  $('#m-purge').addEventListener('click', () => {
    const from = $('#m-from').value;
    const to = $('#m-to').value;
    openPurge({
      from: from ? dayStart(from) : '1970-01-01T00:00:00Z',
      to: to ? nextDay(to) : new Date(Date.now() + 60000).toISOString(),
      label: dayLabel(from, to),
      note: $('#m-reason').value || $('#m-q').value.trim()
        ? 'Se borra todo el periodo, no solo lo que muestran los filtros de motivo o insumo.' : '',
    });
  });

  // Cualquier cambio de stock genera movimientos: recargar si la pestaña está abierta.
  let timer;
  onChange(({ type }) => {
    if (type === 'branch') { rows = []; dirty = true; }
    if (!['item', 'items', 'movement', 'branch', 'count'].includes(type)) return;
    dirty = true;
    if (state.view !== 'movements') return;
    clearTimeout(timer);
    timer = setTimeout(() => showMovements(true), 1200);
  });
}
