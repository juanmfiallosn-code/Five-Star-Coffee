// Utilidades de interfaz compartidas por todas las vistas.

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export function button(label, cls, onClick, attrs = {}) {
  const b = el('button', cls, label);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
  return b;
}

export const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
export const round = (n) => Math.round(n * 10000) / 10000;
export const fmt = (n, digits = 3) => Number(n || 0).toLocaleString('es-HN', { maximumFractionDigits: digits });
export const money = (n) =>
  `L ${Number(n || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Acepta "12,5", "12.5" o "1,250.5". Devuelve NaN si no es un número ≥ 0. */
export function parseNum(v) {
  let s = String(v ?? '').trim();
  if (!s) return NaN;
  s = s.includes(',') && !s.includes('.') ? s.replace(',', '.') : s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? round(n) : NaN;
}

/** Rellena un <select> con [{value, label}] manteniendo la opción elegida si existe. */
export function setOptions(select, options, selected) {
  const keep = selected ?? select.value;
  select.textContent = '';
  for (const o of options) {
    const opt = el('option', null, o.label);
    opt.value = o.value;
    if (o.disabled) opt.disabled = true;
    select.appendChild(opt);
  }
  if (options.some((o) => String(o.value) === String(keep))) select.value = keep;
}

let toastTimer;
export function toast(msg, type = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast ${type}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), type === 'error' ? 4500 : 2800);
}

/** Fecha local de hoy (o desplazada n días) en formato YYYY-MM-DD. */
export function isoDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('es-HN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function fmtDateTime(ts) {
  return new Date(ts).toLocaleString('es-HN', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Cierra un <dialog> al tocar el fondo, con ✕ o con “Cancelar”. */
export function wireDialog(dlg, onClose) {
  const close = () => { if (dlg.open) dlg.close(); };
  dlg.addEventListener('click', (ev) => { if (ev.target === dlg) close(); });
  dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  if (onClose) dlg.addEventListener('close', onClose);
  return close;
}
