// Ajustes (solo administradores): equipo con roles y sucursales, y alertas diarias.
// También arma el “resumen del día” que se comparte por WhatsApp.
import { ROLES } from './config.js';
import * as api from './supabase-service.js';
import { $, $$, el, button, fmt, money, toast, fmtDate, fmtDateTime, wireDialog } from './ui.js';
import { state, unitOf, branchName, roleLabel } from './state.js';

const dlg = $('#set-dlg');
wireDialog(dlg);
let seg = 'team';

export function openSettings() {
  setSeg(seg);
  dlg.showModal();
}

function setSeg(s) {
  seg = s;
  $$('#set-seg button').forEach((b) => {
    b.classList.toggle('on', b.dataset.seg === s);
    b.setAttribute('aria-pressed', String(b.dataset.seg === s));
  });
  if (s === 'team') renderTeam();
  else renderAlerts();
}

/* =========================================================
   Equipo
   ========================================================= */
async function renderTeam() {
  const body = $('#set-body');
  body.textContent = '';
  body.appendChild(el('p', 'hint', 'Para agregar a alguien, créale un usuario en Supabase → Authentication → Add user. Aparecerá aquí como “Sin acceso” y le asignas su rol y sus sucursales.'));

  const legendBox = el('details', 'role-legend');
  legendBox.appendChild(el('summary', null, '¿Qué puede hacer cada rol?'));
  const dl = el('dl');
  for (const r of Object.values(ROLES).reverse()) dl.append(el('dt', null, r.label), el('dd', null, r.desc));
  legendBox.appendChild(dl);
  body.appendChild(legendBox);

  const list = el('div', 'team-list');
  list.appendChild(el('div', 'muted', 'Cargando equipo…'));
  body.appendChild(list);
  let people;
  try {
    people = await api.listStaff();
  } catch (e) {
    list.textContent = '';
    list.appendChild(el('div', 'empty', e.message));
    return;
  }
  if (seg !== 'team') return;
  list.textContent = '';
  for (const p of people) list.appendChild(personRow(p));
}

function personRow(p) {
  const row = el('article', `person${p.role ? '' : ' no-access'}`);
  const me = p.user_id === state.session?.user?.id;
  const head = el('div', 'person-head');
  const who = el('div');
  who.append(el('strong', null, p.email + (me ? ' (tú)' : '')),
    el('span', 'muted', p.last_sign_in_at ? `Último acceso: ${fmtDateTime(p.last_sign_in_at)}` : 'Nunca ha entrado'));
  head.append(who, el('span', `role-chip ${p.role || 'none'}`, roleLabel(p.role)));
  row.appendChild(head);

  const form = el('div', 'person-form');
  const name = el('input');
  name.placeholder = 'Nombre (opcional)';
  name.value = p.name || '';
  name.maxLength = 60;
  name.setAttribute('aria-label', `Nombre de ${p.email}`);
  const role = el('select');
  role.setAttribute('aria-label', `Rol de ${p.email}`);
  for (const [value, label] of [['', 'Sin acceso'], ...Object.entries(ROLES).map(([k, r]) => [k, r.label])]) {
    const o = el('option', null, label);
    o.value = value;
    role.appendChild(o);
  }
  role.value = p.role || '';
  form.append(name, role);
  row.appendChild(form);

  const branches = el('div', 'branch-checks');
  const selected = new Set(p.branches || []);
  for (const b of state.branches) {
    const lab = el('label', 'switch switch-row');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.value = b.id;
    cb.checked = selected.has(b.id);
    lab.append(cb, el('span', 'slider'), el('span', null, b.name));
    branches.appendChild(lab);
  }
  const allNote = el('span', 'hint', 'El administrador ve todas las sucursales.');
  row.append(branches, allNote);

  const acts = el('div', 'person-acts');
  const save = button('Guardar', 'pri', async () => {
    const chosen = $$('input:checked', branches).map((c) => c.value);
    if (role.value && role.value !== 'admin' && !chosen.length) return toast('Elige al menos una sucursal.', 'error');
    save.disabled = true;
    try {
      await api.setStaff(p.user_id, role.value || null, role.value === 'admin' ? [] : chosen, name.value.trim());
      toast(role.value ? `${p.email}: ${roleLabel(role.value)}` : `${p.email}: acceso quitado`);
      p.role = role.value || null;
      row.replaceWith(personRow({ ...p, name: name.value.trim(), branches: chosen }));
    } catch (e) {
      toast(e.message, 'error');
      save.disabled = false;
    }
  });
  save.disabled = true;
  acts.appendChild(save);
  row.appendChild(acts);

  const sync = () => {
    const isAdmin = role.value === 'admin';
    branches.hidden = isAdmin || !role.value;
    allNote.hidden = !isAdmin;
    save.disabled = false;
  };
  role.addEventListener('change', sync);
  name.addEventListener('input', () => { save.disabled = false; });
  branches.addEventListener('change', () => { save.disabled = false; });
  branches.hidden = p.role === 'admin' || !p.role;
  allNote.hidden = p.role !== 'admin';
  return row;
}

/* =========================================================
   Alertas
   ========================================================= */
async function renderAlerts() {
  const body = $('#set-body');
  body.textContent = '';
  body.appendChild(el('p', 'hint', 'Cada mañana se envía por correo un resumen con lo agotado, el stock bajo, lo que vence y la merma del día anterior. El envío automático necesita la función “daily-alerts” instalada en Supabase (ver README).'));
  let rows = [];
  try {
    rows = await api.listAlertSettings();
  } catch (e) {
    body.appendChild(el('div', 'empty', e.message));
    return;
  }
  if (seg !== 'alerts') return;
  const byBranch = new Map(rows.map((r) => [r.branch_id, r]));
  for (const b of state.branches) body.appendChild(alertCard(b, byBranch.get(b.id)));
}

function alertCard(branch, cfg = {}) {
  const card = el('article', 'alert-card');
  const head = el('div', 'person-head');
  const title = el('div');
  title.append(el('strong', null, branch.name),
    el('span', 'muted', cfg.last_sent_on ? `Último envío: ${fmtDate(cfg.last_sent_on)}` : 'Aún no se ha enviado'));
  const toggle = el('label', 'switch');
  const on = el('input');
  on.type = 'checkbox';
  on.checked = Boolean(cfg.enabled);
  on.setAttribute('aria-label', `Alertas activas para ${branch.name}`);
  toggle.append(on, el('span', 'slider'), el('span', null, 'Activas'));
  head.append(title, toggle);
  card.appendChild(head);

  const emails = el('input');
  emails.type = 'text';
  emails.inputMode = 'email';
  emails.placeholder = 'correo@ejemplo.com, otro@ejemplo.com';
  emails.value = (cfg.emails || []).join(', ');
  const hour = el('select');
  for (let h = 4; h <= 12; h++) {
    const o = el('option', null, `${h}:00`);
    o.value = String(h);
    hour.appendChild(o);
  }
  hour.value = String(cfg.send_hour ?? 7);
  const l1 = el('label', null, 'Enviar a');
  l1.appendChild(emails);
  const l2 = el('label', null, 'Hora');
  l2.appendChild(hour);
  const grid = el('div', 'row alert-row');
  grid.append(l1, l2);
  card.appendChild(grid);

  const acts = el('div', 'person-acts');
  const save = button('Guardar', 'pri', async () => {
    const list = emails.value.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
    const bad = list.find((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
    if (bad) return toast(`Correo no válido: ${bad}`, 'error');
    if (on.checked && !list.length) return toast('Escribe al menos un correo.', 'error');
    save.disabled = true;
    try {
      await api.saveAlertSettings({ branch_id: branch.id, enabled: on.checked, emails: list, send_hour: Number(hour.value) });
      toast(`Alertas de ${branch.name} guardadas`);
    } catch (e) {
      toast(e.message, 'error');
      save.disabled = false;
    }
  });
  save.disabled = true;
  for (const n of [on, emails, hour]) n.addEventListener('input', () => { save.disabled = false; });
  hour.addEventListener('change', () => { save.disabled = false; });
  acts.append(button('📤 Ver resumen de hoy', null, () => shareDigest(branch.id)), save);
  card.appendChild(acts);
  return card;
}

/* =========================================================
   Resumen del día (para WhatsApp o correo)
   ========================================================= */
export function digestText(d) {
  const lines = [`☕ Five Star Coffee · ${d.branch}`, `Resumen del ${fmtDate(d.date)}`, ''];
  const list = (title, items, fn) => {
    if (!items?.length) return;
    lines.push(`${title} (${items.length}):`);
    for (const x of items.slice(0, 15)) lines.push(`• ${fn(x)}`);
    if (items.length > 15) lines.push(`• y ${items.length - 15} más…`);
    lines.push('');
  };
  list('🔴 Agotados', d.out, (x) => `${x.name}${x.supplier ? ` (${x.supplier})` : ''}`);
  list('🟠 Stock bajo', d.low, (x) => `${x.name}: ${fmt(x.quantity)} ${unitOf(x.unit).short} (mín. ${fmt(x.min)})`);
  list('⛔ Vencidos', d.expired, (x) => `${x.name} (${fmtDate(x.expires_at)})`);
  list('⏳ Por vencer', d.soon, (x) => `${x.name} (${fmtDate(x.expires_at)})`);
  if (!d.out?.length && !d.low?.length && !d.expired?.length && !d.soon?.length) lines.push('✅ Sin alertas de stock ni vencimientos.', '');
  if (d.yesterday) {
    lines.push('Ayer:', `• Consumo por ventas: ${money(d.yesterday.venta)}`, `• Merma: ${money(d.yesterday.merma)}`,
      `• Compras: ${money(d.yesterday.compra)}`);
  }
  if (d.open_orders) lines.push(`🚚 Pedidos en camino: ${d.open_orders}`);
  return lines.join('\n').trim();
}

export async function shareDigest(branchId = state.branchId) {
  if (!branchId) return toast('Elige una sucursal.', 'error');
  let text;
  try {
    text = digestText(await api.alertDigest(branchId));
  } catch (e) {
    return toast(e.message, 'error');
  }
  if (navigator.share) {
    try {
      await navigator.share({ title: `Resumen · ${branchName(branchId)}`, text });
      return;
    } catch (e) {
      if (e?.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast('Resumen copiado: pégalo en WhatsApp o en un correo');
  } catch {
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  }
}

export function initSettings() {
  $$('#set-seg button').forEach((b) => b.addEventListener('click', () => setSeg(b.dataset.seg)));
}
