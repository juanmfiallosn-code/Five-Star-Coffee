// Reportes: resumen con gráficas, consumo teórico vs. real y márgenes por producto.
import { VARIANCE_GOOD, VARIANCE_WARN } from './config.js';
import * as api from './supabase-service.js';
import { $, $$, el, button, norm, fmt, money, isoDate, fmtDate, toast } from './ui.js';
import { state, onChange, unitOf, branchName, can, foodCost, foodCostStatus } from './state.js';
import { wireExportMenu } from './export.js';
import { barChart, legend, hbars } from './charts.js';
import { openCount } from './count-view.js';
import { openPurge } from './purge.js';

const PERIODS = {
  7: 'Últimos 7 días',
  30: 'Últimos 30 días',
  month: 'Este mes',
  prev: 'Mes anterior',
  90: 'Últimos 90 días',
  custom: 'Personalizado…',
};
const COLORS = { venta: '#1f2a44', merma: '#c4161c' };

let seg = 'summary';
let data = null;      // último resultado cargado (según la pestaña)
let loadSeq = 0;

/* ---------- Periodo ---------- */
const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** { from: Date, to: Date (exclusivo), label } */
function range() {
  const p = $('#rep-period').value;
  const today = startOf(new Date());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (p === 'month') return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: tomorrow, label: PERIODS.month };
  if (p === 'prev') {
    return { from: new Date(today.getFullYear(), today.getMonth() - 1, 1), to: new Date(today.getFullYear(), today.getMonth(), 1), label: PERIODS.prev };
  }
  if (p === 'custom') {
    const f = $('#rep-from').value || isoDate(-30);
    const t = $('#rep-to').value || isoDate(0);
    const from = new Date(`${f}T00:00:00`);
    const to = new Date(`${t}T00:00:00`);
    to.setDate(to.getDate() + 1);
    return { from, to, label: `${fmtDate(f)} – ${fmtDate(t)}` };
  }
  const from = new Date(tomorrow);
  from.setDate(from.getDate() - Number(p));
  return { from, to: tomorrow, label: PERIODS[p] };
}

/* ---------- Render ---------- */
export function renderReports() {
  if (seg === 'margins' && !can('admin')) seg = 'summary';
  $$('#rep-seg button').forEach((b) => {
    b.classList.toggle('on', b.dataset.seg === seg);
    b.setAttribute('aria-pressed', String(b.dataset.seg === seg));
  });
  load();
}

async function load() {
  const body = $('#rep-body');
  if (!state.branchId) {
    body.textContent = '';
    body.appendChild(el('div', 'empty', 'Elige una sucursal.'));
    return;
  }
  const seq = ++loadSeq;
  const r = range();
  body.classList.add('loading');
  try {
    const from = r.from.toISOString();
    const to = r.to.toISOString();
    let res;
    if (seg === 'summary') {
      const days = Math.round((r.to - r.from) / 86400000);
      const bucket = days <= 31 ? 'day' : 'week';
      res = { bucket, r, stats: await api.movementStats(state.branchId, from, to, bucket) };
    } else if (seg === 'consumption') {
      const [rows, last] = await Promise.all([api.consumptionReport(state.branchId, from, to), api.lastCount(state.branchId)]);
      res = { r, rows, last };
    } else {
      res = { r, rows: await api.salesReport(state.branchId, from, to) };
    }
    if (seq !== loadSeq) return;
    data = { seg, ...res };
  } catch (e) {
    if (seq !== loadSeq) return;
    data = null;
    body.classList.remove('loading');
    body.textContent = '';
    body.appendChild(el('div', 'empty', e.message));
    return;
  }
  body.classList.remove('loading');
  body.textContent = '';
  if (seg === 'summary') renderSummary(body);
  if (seg === 'consumption') renderConsumption(body);
  if (seg === 'margins') renderMargins(body);
}

function kpiRow(list) {
  const box = el('div', 'kpis small');
  for (const [label, value, cls = '', sub = ''] of list) {
    const k = el('div', `kpi ${cls}`);
    k.append(el('span', 'kpi-label', label), el('strong', null, value));
    if (sub) k.appendChild(el('span', 'kpi-sub', sub));
    box.appendChild(k);
  }
  return box;
}

function panel(title, sub = '') {
  const p = el('section', 'panel rep-card');
  const h = el('div', 'rep-card-head');
  h.appendChild(el('h3', null, title));
  if (sub) h.appendChild(el('span', 'muted', sub));
  p.appendChild(h);
  return p;
}

/* ---------- Resumen con gráficas ---------- */
/** Rellena días/semanas sin movimientos para que la gráfica sea continua. */
function fillSeries(series, bucket, r) {
  const map = new Map(series.map((x) => [x.period, x]));
  const out = [];
  const d = startOf(r.from);
  if (bucket === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // lunes
  while (d < r.to) {
    const key = ymd(d);
    out.push(map.get(key) || { period: key, venta: 0, merma: 0, compra: 0 });
    d.setDate(d.getDate() + (bucket === 'week' ? 7 : 1));
  }
  return out;
}

function shortDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('es-HN', { day: 'numeric', month: 'short' });
}

function renderSummary(body) {
  const { stats, bucket, r } = data;
  const series = fillSeries(stats.series || [], bucket, r);
  const venta = series.reduce((a, x) => a + Number(x.venta), 0);
  const merma = series.reduce((a, x) => a + Number(x.merma), 0);
  const compra = series.reduce((a, x) => a + Number(x.compra), 0);
  const pct = venta + merma > 0 ? (merma / (venta + merma)) * 100 : 0;
  body.appendChild(kpiRow([
    ['Consumo por ventas', money(venta)],
    ['Pérdida por merma', money(merma), merma ? 'kpi-btn bad' : 'kpi-btn zero', `${fmt(pct, 1)} % de lo consumido`],
    ['Compras', money(compra)],
  ]));

  const main = panel(`Consumo y merma por ${bucket === 'day' ? 'día' : 'semana'}`, r.label);
  const sers = [
    { key: 'venta', label: 'Consumo por ventas', color: COLORS.venta },
    { key: 'merma', label: 'Merma', color: COLORS.merma },
  ];
  main.appendChild(legend(sers));
  const host = el('div', 'chart');
  main.appendChild(host);
  body.appendChild(main);
  if (venta + merma === 0) {
    host.appendChild(el('div', 'empty', 'Sin consumo registrado en este periodo.'));
  } else {
    barChart(host, {
      data: series,
      series: sers,
      label: (d) => shortDate(d.period),
      title: (d, s) => `${bucket === 'week' ? 'Semana del ' : ''}${shortDate(d.period)} · ${s.label}: ${money(d[s.key])}`,
    });
  }

  const grid = el('div', 'rep-grid');
  const causes = panel('Merma por causa');
  const shifts = panel('Merma por turno');
  const top = panel('Insumos con más merma');
  const empty = () => el('p', 'muted', '✓ Sin mermas en este periodo.');
  const asRows = (list) => list.map((x) => ({
    label: x.label, value: Number(x.cost), sub: x.count != null ? `${x.count} registro${x.count === 1 ? '' : 's'}` : null,
  }));
  causes.appendChild(stats.causes?.length ? hbars(asRows(stats.causes), money, 'bad') : empty());
  shifts.appendChild(stats.shifts?.length ? hbars(asRows(stats.shifts), money, 'bad') : empty());
  top.appendChild(stats.top_waste?.length
    ? hbars(stats.top_waste.map((x) => ({ label: x.label, value: Number(x.cost), sub: `${fmt(x.qty)} ${unitOf(x.unit).short}` })), money, 'bad')
    : empty());
  grid.append(causes, shifts, top);
  body.appendChild(grid);
}

/* ---------- Consumo teórico vs. real ---------- */
function consumptionRows() {
  return (data.rows || [])
    .map((x) => {
      const sold = Number(x.sold);
      const waste = Number(x.waste);
      const adjusted = Number(x.adjusted); // negativo = faltó en el conteo
      const real = sold + waste - adjusted;
      const diff = real - sold;
      const diffCost = Number(x.waste_cost) - Number(x.adjusted_cost);
      const pct = sold > 0 ? (diff / sold) * 100 : null;
      const status = sold > 0
        ? (Math.abs(pct) <= VARIANCE_GOOD ? 'ok' : Math.abs(pct) <= VARIANCE_WARN ? 'warn' : 'bad')
        : diff > 0 ? 'bad' : 'ok';
      return { ...x, sold, waste, missing: Math.max(0, -adjusted), extra: Math.max(0, adjusted), real, diff, diffCost, pct, status };
    })
    .filter((x) => x.sold || x.waste || x.missing || x.extra)
    .sort((a, b) => b.diffCost - a.diffCost);
}

function renderConsumption(body) {
  const rows = consumptionRows();
  const theo = rows.reduce((a, x) => a + Number(x.sold_cost), 0);
  const waste = rows.reduce((a, x) => a + Number(x.waste_cost), 0);
  const missing = rows.reduce((a, x) => a + Math.max(0, -Number(x.adjusted_cost)), 0);
  const extra = rows.reduce((a, x) => a + Math.max(0, Number(x.adjusted_cost)), 0);
  const diff = waste + missing - extra;
  const pct = theo > 0 ? (diff / theo) * 100 : null;
  const pctCls = pct == null ? '' : Math.abs(pct) <= VARIANCE_GOOD ? 'kpi-btn zero' : Math.abs(pct) <= VARIANCE_WARN ? 'kpi-btn warn' : 'kpi-btn bad';
  body.appendChild(kpiRow([
    ['Consumo teórico', money(theo), '', 'según ventas y recetas'],
    ['Merma registrada', money(waste), waste ? 'kpi-btn warn' : 'kpi-btn zero'],
    ['Faltante en conteos', money(missing), missing ? 'kpi-btn bad' : 'kpi-btn zero', extra ? `sobrante ${money(extra)}` : 'sin explicar'],
    ['Diferencia total', pct == null ? money(diff) : `${fmt(pct, 1)} %`, pctCls, pct == null ? '' : money(diff)],
  ]));

  const { last, r } = data;
  const countedInPeriod = last && new Date(last.created_at) >= r.from;
  const note = el('div', 'info-strip');
  if (!countedInPeriod) {
    note.append(last
      ? `Sin conteo físico en este periodo (el último fue el ${fmtDate(last.created_at)}). Sin conteos, la diferencia solo incluye la merma registrada. `
      : 'Aún no hay conteos físicos. Sin conteos, la diferencia solo incluye la merma registrada. ');
    if (can('encargado')) note.appendChild(button('Hacer un conteo →', 'link', openCount));
  } else {
    note.append(`Último conteo: ${fmtDate(last.created_at)}. Teórico = lo que debió gastarse según las ventas. Real = teórico + merma + faltantes de los conteos.`);
  }
  body.appendChild(note);

  const card = panel('Teórico vs. real por insumo', r.label);
  if (!rows.length) {
    card.appendChild(el('div', 'empty', 'Sin ventas, mermas ni conteos en este periodo.'));
    body.appendChild(card);
    return;
  }
  const table = el('table', 'data resp');
  const head = el('tr');
  for (const [h, cls] of [['Insumo'], ['Teórico (ventas)', 'r'], ['Merma', 'r'], ['Faltante conteo', 'r'], ['Real', 'r'], ['Diferencia', 'r'], ['Costo dif.', 'r']]) {
    head.appendChild(el('th', cls, h));
  }
  table.appendChild(el('thead')).appendChild(head);
  const tb = el('tbody');
  for (const x of rows) {
    const u = unitOf(x.unit).short;
    const q = (n) => (n ? `${fmt(n)} ${u}` : '—');
    const tr = el('tr');
    const name = el('td', 'name');
    name.append(el('strong', null, x.supply_name), el('span', 'code', x.supply_code));
    const pctTd = el('td', 'r');
    pctTd.appendChild(el('span', `badge ${x.status}`, x.pct == null ? (x.diff > 0 ? 'Sin ventas' : '—') : `${x.pct > 0 ? '+' : ''}${fmt(x.pct, 1)} %`));
    const cells = [
      name,
      td('r', q(x.sold), 'Teórico'), td('r', q(x.waste), 'Merma'),
      td(`r${x.missing ? ' neg' : ''}`, x.missing ? q(x.missing) : x.extra ? `+${q(x.extra)}` : '—', 'Faltante'),
      td('r', q(x.real), 'Real'), pctTd, td('r strong', x.diffCost ? money(x.diffCost) : '—', 'Costo dif.'),
    ];
    pctTd.dataset.label = 'Diferencia';
    tr.append(...cells);
    tb.appendChild(tr);
  }
  table.appendChild(tb);
  const wrap = el('div', 'table-wrap flat');
  wrap.appendChild(table);
  card.appendChild(wrap);
  body.appendChild(card);
}

function td(cls, text, label) {
  const c = el('td', cls, text);
  if (label) c.dataset.label = label;
  return c;
}

/* ---------- Márgenes ---------- */
function marginRows() {
  return (data.rows || [])
    .map((x) => {
      const revenue = Number(x.revenue);
      const cost = Number(x.cost);
      const recipe = state.recipes.find((r) => r.id === x.recipe_id);
      return { ...x, revenue, cost, units: Number(x.units), margin: revenue - cost, fc: foodCost(cost, revenue), price: recipe?.price };
    })
    .sort((a, b) => b.margin - a.margin);
}

function renderMargins(body) {
  const rows = marginRows();
  const revenue = rows.reduce((a, x) => a + x.revenue, 0);
  const cost = rows.reduce((a, x) => a + x.cost, 0);
  const fc = foodCost(cost, revenue);
  const fcs = foodCostStatus(fc);
  body.appendChild(kpiRow([
    ['Ventas', money(revenue)],
    ['Costo de insumos', money(cost)],
    ['Margen bruto', money(revenue - cost), 'kpi-value'],
    ['Food cost', fc == null ? '—' : `${fmt(fc, 1)} %`, fcs ? `kpi-btn ${fcs === 'ok' ? 'zero' : fcs}` : '', 'meta ≤ 30 %'],
  ]));
  const card = panel('Margen por producto', data.r.label);
  if (!rows.length) {
    card.appendChild(el('div', 'empty', 'Sin ventas registradas en este periodo.'));
    body.appendChild(card);
    return;
  }
  if (rows.some((x) => !x.revenue)) {
    card.appendChild(el('p', 'hint', 'Los productos sin precio (o vendidos antes de ponerle precio) aparecen sin ventas. Asigna el precio en Ventas → Recetas.'));
  }
  const table = el('table', 'data resp');
  const head = el('tr');
  for (const [h, cls] of [['Producto'], ['Vendidos', 'r'], ['Ventas', 'r'], ['Costo', 'r'], ['Margen', 'r'], ['Food cost', 'r']]) {
    head.appendChild(el('th', cls, h));
  }
  table.appendChild(el('thead')).appendChild(head);
  const tb = el('tbody');
  for (const x of rows) {
    const tr = el('tr');
    const name = el('td', 'name');
    name.append(el('strong', null, x.recipe_name), el('span', 'muted', x.price ? `Precio actual ${money(x.price)}` : 'Sin precio'));
    const fcTd = el('td', 'r');
    fcTd.dataset.label = 'Food cost';
    const st = foodCostStatus(x.fc);
    fcTd.appendChild(el('span', `badge ${st || 'warn'}`, x.fc == null ? 'Sin precio' : `${fmt(x.fc, 1)} %`));
    tr.append(name, td('r', fmt(x.units), 'Vendidos'), td('r', x.revenue ? money(x.revenue) : '—', 'Ventas'),
      td('r', money(x.cost), 'Costo'), td('r strong', x.revenue ? money(x.margin) : '—', 'Margen'), fcTd);
    tb.appendChild(tr);
  }
  table.appendChild(tb);
  const wrap = el('div', 'table-wrap flat');
  wrap.appendChild(table);
  card.appendChild(wrap);
  body.appendChild(card);
}

/* ---------- Exportación ---------- */
function report() {
  const base = norm(branchName()).replace(/\W+/g, '-');
  if (!data || data.seg !== seg) return { rows: [] };
  const subtitle = `Sucursal: ${branchName()} · ${data.r.label}`;
  if (seg === 'summary') {
    const rows = fillSeries(data.stats.series || [], data.bucket, data.r)
      .map((x) => ({ period: shortDate(x.period), venta: Number(x.venta), merma: Number(x.merma), compra: Number(x.compra) }));
    if (!rows.some((x) => x.venta || x.merma || x.compra)) return { rows: [] };
    for (const c of data.stats.causes || []) rows.push({ _style: 'subtotal', period: `Merma: ${c.label}`, merma: Number(c.cost) });
    return {
      title: 'Resumen de consumo y merma', subtitle, filename: `resumen-${base}`,
      columns: [
        { key: 'period', label: data.bucket === 'day' ? 'Día' : 'Semana' }, { key: 'venta', label: 'Consumo por ventas', type: 'money' },
        { key: 'merma', label: 'Merma', type: 'money' }, { key: 'compra', label: 'Compras', type: 'money' },
      ],
      rows,
    };
  }
  if (seg === 'consumption') {
    const rows = consumptionRows().map((x) => ({
      code: x.supply_code, name: x.supply_name, unit: unitOf(x.unit).short, sold: x.sold, waste: x.waste,
      missing: x.missing - x.extra, real: x.real, pct: x.pct == null ? '' : `${fmt(x.pct, 1)} %`, cost: x.diffCost,
    }));
    return {
      title: 'Consumo teórico vs. real', subtitle, filename: `consumo-real-${base}`,
      columns: [
        { key: 'code', label: 'Código' }, { key: 'name', label: 'Insumo' }, { key: 'unit', label: 'Unidad' },
        { key: 'sold', label: 'Teórico (ventas)', type: 'num' }, { key: 'waste', label: 'Merma', type: 'num' },
        { key: 'missing', label: 'Faltante conteo', type: 'num' }, { key: 'real', label: 'Real', type: 'num' },
        { key: 'pct', label: 'Diferencia' }, { key: 'cost', label: 'Costo dif.', type: 'money' },
      ],
      rows,
    };
  }
  const rows = marginRows().map((x) => ({
    name: x.recipe_name, units: x.units, revenue: x.revenue, cost: x.cost, margin: x.margin,
    fc: x.fc == null ? '' : `${fmt(x.fc, 1)} %`,
  }));
  if (rows.length) {
    const t = rows.reduce((a, x) => ({ revenue: a.revenue + x.revenue, cost: a.cost + x.cost }), { revenue: 0, cost: 0 });
    rows.push({ _style: 'total', name: 'TOTAL', revenue: t.revenue, cost: t.cost, margin: t.revenue - t.cost });
  }
  return {
    title: 'Margen por producto', subtitle, filename: `margenes-${base}`,
    columns: [
      { key: 'name', label: 'Producto' }, { key: 'units', label: 'Vendidos', type: 'num' },
      { key: 'revenue', label: 'Ventas', type: 'money' }, { key: 'cost', label: 'Costo', type: 'money' },
      { key: 'margin', label: 'Margen', type: 'money' }, { key: 'fc', label: 'Food cost' },
    ],
    rows,
  };
}

export function initReports() {
  const sel = $('#rep-period');
  for (const [value, label] of Object.entries(PERIODS)) {
    const o = el('option', null, label);
    o.value = value;
    sel.appendChild(o);
  }
  sel.value = '30';
  $('#rep-from').value = isoDate(-30);
  $('#rep-to').value = isoDate(0);
  sel.addEventListener('change', () => {
    const custom = sel.value === 'custom';
    $('#rep-from').hidden = !custom;
    $('#rep-to').hidden = !custom;
    load();
  });
  $('#rep-from').addEventListener('change', load);
  $('#rep-to').addEventListener('change', load);
  $$('#rep-seg button').forEach((b) => b.addEventListener('click', () => { seg = b.dataset.seg; renderReports(); }));
  wireExportMenu($('.export[data-scope="reports"]'), report, (e) => toast(e.message, 'error'));
  $('#rep-purge').addEventListener('click', () => {
    const r = range();
    openPurge({ from: r.from, to: r.to, label: r.label });
  });
  onChange(({ type }) => {
    if (type === 'branch') data = null;
    if (['branch', 'movement', 'count'].includes(type) && state.view === 'reports') load();
  });
}
