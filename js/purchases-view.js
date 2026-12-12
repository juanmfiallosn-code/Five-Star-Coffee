// Lista de compras sugerida: insumos con stock bajo o agotados, agrupados por proveedor.
import { $, el, button, norm, fmt, money, parseNum, toast, isoDate, fmtDate } from './ui.js';
import { state, onChange, unitOf, unitLabel, qtyText, stockStatus, suggestedOrder, branchName, STOCK_LABEL } from './state.js';
import { wireExportMenu } from './export.js';

const overrides = new Map(); // id -> cantidad a pedir editada por el usuario
const NO_SUPPLIER = 'Sin proveedor asignado';

function orderQty(i) {
  return overrides.has(i.id) ? overrides.get(i.id) : suggestedOrder(i);
}

/** [{ supplier, lines: [{ item, qty, cost }], total }] ordenado por proveedor. */
function buildGroups() {
  const groups = new Map();
  for (const i of state.items) {
    if (stockStatus(i) === 'ok') continue;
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

export function renderPurchases() {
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
  kpi('Costo estimado del pedido', money(total), 'kpi-value');
  kpi('Insumos a pedir', String(lines));
  kpi('Agotados', String(out), out ? 'kpi-btn bad' : 'kpi-btn zero');
  kpi('Proveedores', String(groups.length));

  if (!groups.length) {
    list.appendChild(el('div', 'empty', '✓ Todo en orden: ningún insumo está en stock bajo ni agotado.'));
    return;
  }
  for (const g of groups) {
    const box = el('section', 'po-group');
    const head = el('div', 'po-head');
    const title = el('div');
    title.append(el('h3', null, g.supplier), el('div', 'sub', `${g.lines.length} insumo${g.lines.length > 1 ? 's' : ''}`));
    const acts = el('div', 'po-head-acts');
    acts.append(el('strong', null, money(g.total)), button('📋 Copiar pedido', null, () => copyOrder(g)));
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
        el('span', null, `${i.code} · Actual: ${qtyText(i.quantity, i.unit)} · Mínimo: ${qtyText(i.min_stock, i.unit)}`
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

async function copyOrder(g) {
  const text = [
    `Pedido Five Star Coffee · ${branchName()} · ${fmtDate(isoDate())}`,
    `Proveedor: ${g.supplier}`,
    '',
    ...g.lines.map(({ item: i, qty }) => `• ${i.name} (${i.code}): ${fmt(qty)} ${unitLabel(i.unit, qty)}`),
    '',
    `Total estimado: ${money(g.total)}`,
  ].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('Pedido copiado: pégalo en WhatsApp o correo');
  } catch {
    toast('No se pudo copiar el pedido.', 'error');
  }
}

function purchasesReport() {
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

export function initPurchases() {
  wireExportMenu($('.export[data-scope="purchases"]'), purchasesReport, (e) => toast(e.message, 'error'));
  onChange(({ type }) => {
    if (type === 'branch') overrides.clear();
    if (['item', 'items', 'branch'].includes(type) && state.view === 'purchases') renderPurchases();
  });
}
