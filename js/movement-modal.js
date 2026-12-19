// Modal de movimientos: Compra (+), Merma (−), Traslado (⇄) y Ajuste por conteo.
import { WASTE_CAUSES } from './config.js';
import * as api from './supabase-service.js';
import { $, $$, el, money, round, parseNum, setOptions, toast, wireDialog } from './ui.js';
import { state, emit, findItem, upsertItem, unitOf, qtyText, branchName, can } from './state.js';
import { flush } from './inventory.js';

const dlg = $('#mov-dlg');
const close = wireDialog(dlg);
let type = 'compra';

const TITLES = {
  compra: 'Registrar compra / entrada',
  merma: 'Registrar merma',
  traslado: 'Traslado a otra sucursal',
  ajuste: 'Ajuste por conteo físico',
};

/** @param {{supplyId?:string, type?:'compra'|'merma'|'traslado'|'ajuste'}} opts */
export function openMovement({ supplyId = null, type: t = 'compra' } = {}) {
  if (!state.items.length) return toast('No hay insumos en esta sucursal.', 'error');
  if (!can('encargado')) t = 'merma'; // el barista solo registra mermas
  const sorted = [...state.items].sort((a, b) => a.name.localeCompare(b.name, 'es'));
  setOptions($('#mov-supply'), sorted.map((i) => ({ value: i.id, label: `${i.name} · ${i.code} (${qtyText(i.quantity, i.unit)})` })),
    supplyId || sorted[0].id);
  if (supplyId) $('#mov-supply').value = supplyId;
  setOptions($('#mov-dest'), state.branches.filter((b) => b.id !== state.branchId).map((b) => ({ value: b.id, label: b.name })));
  $('#mov-qty').value = '';
  $('#mov-note').value = '';
  $('#mov-cause').value = WASTE_CAUSES[0];
  $('#mov-err').textContent = '';
  setType(t);
  onSupplyChange();
  dlg.showModal();
  $('#mov-qty').focus();
}

function setType(t) {
  type = t;
  $$('#mov-type button').forEach((b) => {
    b.classList.toggle('on', b.dataset.type === t);
    b.setAttribute('aria-pressed', String(b.dataset.type === t));
  });
  $('#mov-title').textContent = TITLES[t];
  $$('#mov-form [data-for]').forEach((n) => (n.hidden = n.dataset.for !== t));
  $('#mov-qty-label').textContent = t === 'ajuste' ? 'Stock contado (real)' : 'Cantidad';
  $('#mov-save').textContent = t === 'merma' ? 'Registrar merma' : t === 'traslado' ? 'Trasladar' : 'Registrar';
  $('#mov-save').classList.toggle('del', t === 'merma');
  $('#mov-save').classList.toggle('pri', t !== 'merma');
  updatePreview();
}

function current() {
  return findItem($('#mov-supply').value);
}

function onSupplyChange() {
  const s = current();
  if (!s) return;
  $('#mov-unit').value = unitOf(s.unit).many;
  $('#mov-cost').value = '';
  $('#mov-cost').placeholder = Number(s.unit_cost) ? `${Number(s.unit_cost)} (costo actual)` : '0.00';
  updatePreview();
}

/** Resultado esperado del movimiento, o un mensaje de error. */
function compute() {
  const s = current();
  if (!s) return { error: 'Elige un insumo.' };
  const q = parseNum($('#mov-qty').value);
  if (Number.isNaN(q)) return { error: $('#mov-qty').value.trim() ? 'Cantidad no válida.' : null };
  const have = Number(s.quantity);
  if (type === 'ajuste') return { s, q, after: q, delta: round(q - have) };
  if (q <= 0) return { error: 'La cantidad debe ser mayor que 0.' };
  if ((type === 'merma' || type === 'traslado') && q > have) {
    return { error: `Stock insuficiente: solo hay ${qtyText(have, s.unit)}.` };
  }
  const delta = type === 'compra' ? q : -q;
  return { s, q, delta, after: round(have + delta) };
}

function updatePreview() {
  const box = $('#mov-preview');
  box.textContent = '';
  const r = compute();
  if (r.error) box.appendChild(el('div', 'loss', r.error));
  if (!r.s) return;
  const s = r.s;
  box.appendChild(el('div', null, `Stock: ${qtyText(s.quantity, s.unit)} → ${qtyText(r.after, s.unit)}`));
  if (type === 'merma') {
    box.appendChild(el('div', 'loss', `Pérdida económica: ${money(r.q * Number(s.unit_cost || 0))}`));
    if (!Number(s.unit_cost)) box.appendChild(el('div', 'hint', 'Este insumo no tiene costo unitario: la pérdida se registrará en L 0.00.'));
  }
  if (type === 'compra') {
    const typed = parseNum($('#mov-cost').value);
    const paid = Number.isNaN(typed) ? Number(s.unit_cost || 0) : typed;
    box.appendChild(el('div', 'gain', `Costo de la compra: ${money(r.q * paid)}`));
    // Costo promedio ponderado (igual que en el servidor).
    const have = Number(s.quantity);
    const old = Number(s.unit_cost || 0);
    const avg = have > 0 && old > 0 ? (have * old + r.q * paid) / (have + r.q) : paid;
    if (Math.abs(avg - old) >= 0.005) {
      box.appendChild(el('div', 'hint', `Costo promedio: ${money(old)} → ${money(avg)} por ${unitOf(s.unit).one}`));
    }
  }
  if (type === 'ajuste' && r.delta) {
    box.appendChild(el('div', r.delta < 0 ? 'loss' : 'gain',
      `Diferencia: ${r.delta > 0 ? '+' : ''}${qtyText(r.delta, s.unit)} (${money(Math.abs(r.delta) * Number(s.unit_cost || 0))})`));
  }
  if (type === 'traslado') {
    const dest = state.branches.find((b) => b.id === $('#mov-dest').value);
    box.appendChild(el('div', null, dest ? `Se sumará a “${dest.name}” (si no existe allí, se crea).` : 'No hay otra sucursal: crea una primero.'));
  }
}

async function submit(ev) {
  ev.preventDefault();
  const err = $('#mov-err');
  const r = compute();
  if (r.error !== undefined) return (err.textContent = r.error || 'Ingresa una cantidad.');
  if (type === 'ajuste' && !r.delta) return (err.textContent = 'El stock contado es igual al actual: no hay nada que ajustar.');
  if (type === 'traslado' && !$('#mov-dest').value) return (err.textContent = 'Elige la sucursal de destino.');
  const note = [type === 'merma' ? $('#mov-cause').value : '', $('#mov-note').value.trim()].filter(Boolean).join(' · ');
  let unitCost = null;
  if (type === 'compra' && $('#mov-cost').value.trim()) {
    unitCost = parseNum($('#mov-cost').value);
    if (Number.isNaN(unitCost)) return (err.textContent = 'El costo unitario no es válido.');
  }
  err.textContent = '';

  const btn = $('#mov-save');
  btn.disabled = true;
  try {
    await flush(r.s.id); // primero los toques + / − pendientes
    const row = type === 'traslado'
      ? await api.transferSupply({ supplyId: r.s.id, toBranchId: $('#mov-dest').value, quantity: r.q, note: $('#mov-note').value.trim() })
      : await api.registerMovement({ supplyId: r.s.id, reason: type, quantity: r.q, note, unitCost });
    upsertItem(row);
    emit('item', r.s.id);
    emit('movement');
    close();
    const msgs = {
      compra: `Compra registrada: +${qtyText(r.q, r.s.unit)}`,
      merma: `Merma registrada · pérdida ${money(r.q * Number(row?.unit_cost ?? r.s.unit_cost ?? 0))}`,
      traslado: `Trasladado a ${branchName($('#mov-dest').value)}`,
      ajuste: 'Ajuste registrado',
    };
    toast(msgs[type]);
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

export function initMovementModal() {
  setOptions($('#mov-cause'), WASTE_CAUSES.map((c) => ({ value: c, label: c })));
  $$('#mov-type button').forEach((b) => b.addEventListener('click', () => setType(b.dataset.type)));
  $('#mov-supply').addEventListener('change', onSupplyChange);
  for (const id of ['#mov-qty', '#mov-cost', '#mov-dest']) $(id).addEventListener('input', updatePreview);
  $('#mov-dest').addEventListener('change', updatePreview);
  $('#mov-form').addEventListener('submit', submit);
}
