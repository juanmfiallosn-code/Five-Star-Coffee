// Conteo físico guiado: se cuentan los insumos uno por uno (por categoría),
// se revisan las diferencias y se confirma todo de una vez.
// El borrador se guarda en el teléfono, así no se pierde si se cierra.
import { CATEGORIES } from './config.js';
import * as api from './supabase-service.js';
import { $, el, button, norm, round, fmt, money, parseNum, toast, wireDialog } from './ui.js';
import { state, emit, upsertItem, unitOf, unitLabel, qtyText, categoryLabel, branchName } from './state.js';
import { flushAll } from './inventory.js';

const dlg = $('#count-dlg');
const close = wireDialog(dlg);
const draftKey = () => `fsc.count.${state.branchId}`;
let counts = new Map(); // supply_id -> cantidad contada (texto tal cual se escribió)
let category = 'all';
let step = 1;

function loadDraft() {
  try {
    counts = new Map(Object.entries(JSON.parse(localStorage.getItem(draftKey()) || '{}')));
  } catch {
    counts = new Map();
  }
}
function saveDraft() {
  if (counts.size) localStorage.setItem(draftKey(), JSON.stringify(Object.fromEntries(counts)));
  else localStorage.removeItem(draftKey());
}

/** Insumos ordenados como están en la bodega: por categoría y nombre. */
function sortedItems() {
  const order = Object.keys(CATEGORIES);
  return [...state.items].sort((a, b) =>
    order.indexOf(a.category) - order.indexOf(b.category) || a.name.localeCompare(b.name, 'es'));
}

/** Diferencias válidas: [{ item, counted, diff, value }] */
function differences() {
  const out = [];
  for (const i of state.items) {
    if (!counts.has(i.id)) continue;
    const n = parseNum(counts.get(i.id));
    if (Number.isNaN(n)) continue;
    const diff = round(n - Number(i.quantity));
    out.push({ item: i, counted: n, diff, value: diff * Number(i.unit_cost || 0) });
  }
  return out;
}

export function openCount() {
  if (!state.items.length) return toast('No hay insumos en esta sucursal.', 'error');
  loadDraft();
  // Quitar del borrador insumos que ya no existen.
  for (const id of counts.keys()) if (!state.items.some((i) => i.id === id)) counts.delete(id);
  category = 'all';
  $('#count-q').value = '';
  $('#count-err').textContent = '';
  $('#count-sub').textContent = `${branchName()} · ${state.items.length} insumos`
    + (counts.size ? ' · continúas un conteo guardado' : '');
  setStep(1);
  dlg.showModal();
}

function setStep(n) {
  step = n;
  $('#count-step1').hidden = n !== 1;
  $('#count-step2').hidden = n !== 2;
  $('#count-back').hidden = n !== 2;
  $('#count-clear').hidden = n !== 1;
  $('#count-next').textContent = n === 1 ? 'Revisar diferencias →' : 'Confirmar conteo';
  $('#count-err').textContent = '';
  if (n === 1) renderCounting();
  else renderReview();
  dlg.querySelector('.sheet').scrollTop = 0;
}

/* ---------- Paso 1: contar ---------- */
function renderProgress() {
  const done = state.items.filter((i) => counts.has(i.id) && !Number.isNaN(parseNum(counts.get(i.id)))).length;
  const total = state.items.length;
  $('#count-bar').style.width = `${total ? (done / total) * 100 : 0}%`;
  $('#count-progress').textContent = `${done} de ${total} contados`;
}

function renderCats() {
  const box = $('#count-cats');
  box.textContent = '';
  const present = new Set(state.items.map((i) => i.category));
  const chip = (key, label) => {
    const inCat = state.items.filter((i) => key === 'all' || i.category === key);
    const done = inCat.filter((i) => counts.has(i.id)).length;
    const b = button(label, category === key ? 'on' : '', () => { category = key; renderCounting(); });
    b.setAttribute('aria-pressed', String(category === key));
    b.appendChild(el('span', 'count', done === inCat.length ? '✓' : `${done}/${inCat.length}`));
    box.appendChild(b);
  };
  chip('all', 'Todo');
  for (const [key, label] of Object.entries(CATEGORIES)) if (present.has(key)) chip(key, label);
}

function diffChip(i, raw) {
  const n = parseNum(raw);
  if (raw === undefined || String(raw).trim() === '') return el('span', 'diff muted', 'Sin contar');
  if (Number.isNaN(n)) return el('span', 'diff bad', 'Número no válido');
  const d = round(n - Number(i.quantity));
  if (!d) return el('span', 'diff ok', '✓ Coincide');
  const v = d * Number(i.unit_cost || 0);
  return el('span', `diff ${d < 0 ? 'bad' : 'warn'}`,
    `${d > 0 ? '+' : '−'}${fmt(Math.abs(d))} ${unitOf(i.unit).short}${v ? ` · ${d > 0 ? '+' : '−'}${money(Math.abs(v))}` : ''}`);
}

function renderCounting() {
  renderCats();
  renderProgress();
  const blind = $('#count-blind').checked;
  const q = norm($('#count-q').value.trim());
  const list = $('#count-list');
  list.textContent = '';
  const items = sortedItems().filter((i) =>
    (category === 'all' || i.category === category) && (!q || norm(i.name).includes(q) || norm(i.code).includes(q)));
  if (!items.length) {
    list.appendChild(el('div', 'empty', 'No hay insumos con ese filtro.'));
    return;
  }
  let lastCat = null;
  for (const i of items) {
    if (category === 'all' && i.category !== lastCat) {
      lastCat = i.category;
      list.appendChild(el('h4', 'count-cat', categoryLabel(i.category)));
    }
    const row = el('div', `count-row${counts.has(i.id) ? ' done' : ''}`);
    const info = el('div', 'info');
    const name = el('strong', null, i.name);
    info.append(name, el('span', 'muted', blind ? i.code : `${i.code} · Sistema: ${qtyText(i.quantity, i.unit)}`));
    const field = el('div', 'count-field');
    const input = el('input');
    input.inputMode = 'decimal';
    input.placeholder = '—';
    input.value = counts.get(i.id) ?? '';
    input.setAttribute('aria-label', `Cantidad contada de ${i.name} en ${unitLabel(i.unit, 2)}`);
    input.enterKeyHint = 'next';
    const chipBox = el('div', 'chip-box');
    chipBox.appendChild(blind ? el('span', 'diff muted', counts.has(i.id) ? 'Contado' : 'Sin contar') : diffChip(i, counts.get(i.id)));
    input.addEventListener('input', () => {
      const v = input.value.trim();
      if (v === '') counts.delete(i.id);
      else counts.set(i.id, v);
      saveDraft();
      row.classList.toggle('done', counts.has(i.id));
      chipBox.textContent = '';
      chipBox.appendChild(blind ? el('span', 'diff muted', counts.has(i.id) ? 'Contado' : 'Sin contar') : diffChip(i, counts.get(i.id)));
      renderProgress();
    });
    input.addEventListener('change', renderCats);
    input.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      const inputs = [...list.querySelectorAll('input')];
      const next = inputs[inputs.indexOf(input) + 1];
      if (next) next.focus();
      else input.blur();
    });
    field.append(input, el('span', 'unit', unitOf(i.unit).short));
    const right = el('div', 'count-right');
    right.append(field, chipBox);
    row.append(info, right);
    list.appendChild(row);
  }
}

/* ---------- Paso 2: revisar ---------- */
function renderReview() {
  const box = $('#count-step2');
  box.textContent = '';
  const all = differences();
  const changed = all.filter((d) => d.diff !== 0).sort((a, b) => a.value - b.value);
  const missingValue = changed.filter((d) => d.value < 0).reduce((a, d) => a + d.value, 0);
  const extraValue = changed.filter((d) => d.value > 0).reduce((a, d) => a + d.value, 0);
  const pending = state.items.length - all.length;

  const kpis = el('div', 'kpis small');
  const kpi = (label, value, cls = '') => {
    const k = el('div', `kpi ${cls}`);
    k.append(el('span', 'kpi-label', label), el('strong', null, value));
    kpis.appendChild(k);
  };
  kpi('Contados', `${all.length} de ${state.items.length}`);
  kpi('Con diferencia', String(changed.length), changed.length ? 'kpi-btn warn' : 'kpi-btn zero');
  kpi('Faltante', money(Math.abs(missingValue)), missingValue ? 'kpi-btn bad' : 'kpi-btn zero');
  kpi('Sobrante', money(extraValue));
  box.appendChild(kpis);

  if (pending > 0) {
    box.appendChild(el('p', 'info-strip', `${pending} insumo${pending > 1 ? 's' : ''} sin contar: no se modifican.`));
  }
  if (!all.length) {
    box.appendChild(el('div', 'empty', 'Todavía no has contado ningún insumo.'));
    return;
  }
  if (!changed.length) {
    box.appendChild(el('div', 'empty ok-box', '✓ Todo coincide con el sistema. Al confirmar quedará registrado el conteo.'));
    return;
  }
  const list = el('div', 'review-list');
  for (const d of changed) {
    const i = d.item;
    const row = el('div', `review-row ${d.diff < 0 ? 'neg' : 'pos'}`);
    const info = el('div');
    info.append(el('strong', null, i.name),
      el('span', 'muted', `Sistema ${qtyText(i.quantity, i.unit)} → Contado ${qtyText(d.counted, i.unit)}`));
    const nums = el('div', 'r');
    nums.append(
      el('strong', d.diff < 0 ? 'neg' : 'pos', `${d.diff > 0 ? '+' : '−'}${fmt(Math.abs(d.diff))} ${unitOf(i.unit).short}`),
      el('span', 'muted', d.value ? `${d.value > 0 ? '+' : '−'}${money(Math.abs(d.value))}` : 'sin costo'),
    );
    row.append(info, nums);
    list.appendChild(row);
  }
  box.appendChild(list);
  box.appendChild(el('p', 'hint', 'Al confirmar, el stock de cada insumo queda igual a lo contado y cada diferencia se guarda en el historial como “Conteo físico”.'));
}

async function submit(ev) {
  ev.preventDefault();
  const err = $('#count-err');
  if (step === 1) {
    const bad = state.items.find((i) => counts.has(i.id) && Number.isNaN(parseNum(counts.get(i.id))));
    if (bad) return (err.textContent = `Revisa la cantidad de “${bad.name}”: no es un número válido.`);
    if (!counts.size) return (err.textContent = 'Cuenta al menos un insumo.');
    return setStep(2);
  }
  const items = differences().map((d) => ({ supply_id: d.item.id, counted: d.counted }));
  if (!items.length) return (err.textContent = 'No hay cantidades para registrar.');
  const btn = $('#count-next');
  btn.disabled = true;
  btn.textContent = 'Registrando…';
  try {
    await flushAll();
    const res = await api.registerCount(state.branchId, items);
    for (const row of res.supplies || []) upsertItem(row);
    counts.clear();
    saveDraft();
    close();
    emit('items');
    emit('movement');
    emit('count');
    const v = Number(res.diff_value);
    toast(`Conteo #${res.number} registrado · ${res.changed} ajuste${res.changed === 1 ? '' : 's'}`
      + (v ? ` · ${v < 0 ? 'faltante' : 'sobrante'} ${money(Math.abs(v))}` : ''));
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = step === 1 ? 'Revisar diferencias →' : 'Confirmar conteo';
  }
}

export function initCount() {
  $('#count-btn').addEventListener('click', () => {
    $('.export.more').open = false;
    openCount();
  });
  $('#count-q').addEventListener('input', renderCounting);
  $('#count-blind').addEventListener('change', renderCounting);
  $('#count-back').addEventListener('click', () => setStep(1));
  $('#count-clear').addEventListener('click', () => {
    if (counts.size && !confirm('¿Borrar todo lo contado hasta ahora?')) return;
    counts.clear();
    saveDraft();
    renderCounting();
  });
  $('#count-form').addEventListener('submit', submit);
}
