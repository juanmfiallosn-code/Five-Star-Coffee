// Borrar historial de un periodo (solo administrador), con “mantener para borrar”.
import * as api from './supabase-service.js';
import { $, el, toast, wireDialog, fmtDate } from './ui.js';
import { state, emit, branchName, can } from './state.js';
import { holdButton } from './fx.js';

let current = null; // { from, to, label }
let seq = 0;

const plural = (n, one, many) => `${n.toLocaleString('es-HN')} ${n === 1 ? one : many}`;

/**
 * from / to: Date o ISO (to es exclusivo). label: texto del periodo para mostrar.
 */
export async function openPurge({ from, to, label, note = '' }) {
  if (!can('admin') || !state.branchId) return;
  current = { from: new Date(from).toISOString(), to: new Date(to).toISOString(), branch: state.branchId };
  const dlg = $('#purge-dlg');
  $('#purge-sub').textContent = `${branchName()} · ${label}`;
  $('#purge-err').textContent = '';
  const sum = $('#purge-sum');
  sum.textContent = 'Contando registros…';
  sum.className = 'purge-sum loading';
  const acts = $('#purge-acts');
  acts.textContent = '';
  const hold = holdButton({
    label: '🗑 Mantén presionado para borrar',
    holding: 'Sigue presionando…',
    busy: 'Borrando…',
    ms: 1600,
    onConfirm: confirmPurge,
  });
  hold.disabled = true;
  acts.appendChild(hold);
  if (note) acts.appendChild(el('p', 'hint', note));
  if (!dlg.open) dlg.showModal();

  const mySeq = ++seq;
  try {
    const r = await api.purgeHistory(current.branch, current.from, current.to, true);
    if (mySeq !== seq) return;
    const total = r.movements + r.sales + r.counts;
    sum.className = `purge-sum${total ? '' : ' empty'}`;
    sum.textContent = '';
    if (!total) {
      sum.textContent = 'No hay nada que borrar en este periodo.';
      return;
    }
    sum.append(el('span', 'purge-lead', 'Se borrarán:'));
    const ul = el('div', 'purge-counts');
    const chip = (n, one, many) => { if (n) ul.appendChild(el('span', 'purge-chip', plural(n, one, many))); };
    chip(r.movements, 'movimiento', 'movimientos');
    chip(r.sales, 'venta', 'ventas');
    chip(r.counts, 'conteo físico', 'conteos físicos');
    sum.appendChild(ul);
    hold.disabled = false;
  } catch (e) {
    if (mySeq !== seq) return;
    sum.className = 'purge-sum empty';
    sum.textContent = '';
    $('#purge-err').textContent = e.message;
  }
}

async function confirmPurge() {
  if (!current) return;
  try {
    const r = await api.purgeHistory(current.branch, current.from, current.to, false);
    $('#purge-dlg').close();
    const total = r.movements + r.sales + r.counts;
    toast(`Historial borrado: ${plural(total, 'registro', 'registros')}`);
    emit('movement');
    emit('count');
  } catch (e) {
    $('#purge-err').textContent = e.message;
  }
}

export function initPurge() {
  wireDialog($('#purge-dlg'), () => { seq++; current = null; });
}

export const dayLabel = (fromYmd, toYmd) => `${fromYmd ? fmtDate(fromYmd) : 'el inicio'} – ${toYmd ? fmtDate(toYmd) : 'hoy'}`;
