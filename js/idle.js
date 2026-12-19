// Cierre de sesión por inactividad (30 minutos).
//
// Se usa una cookie (fsc_actividad) que guarda la hora de la última actividad y que el
// navegador borra sola a los 30 minutos. Cada toque, tecla o desplazamiento la renueva.
// Como la cookie es compartida, la actividad en cualquier pestaña mantiene viva la sesión
// en todas; y si alguien vuelve a abrir la página después de 30 minutos, la cookie ya no
// existe y la sesión se cierra antes de mostrar nada.
import { $ } from './ui.js';

export const IDLE_MINUTES = 30;
const IDLE_MS = IDLE_MINUTES * 60 * 1000;
const WARN_MS = 60 * 1000;          // avisar 1 minuto antes
const COOKIE = 'fsc_actividad';
const WRITE_EVERY = 15 * 1000;      // no reescribir la cookie más de una vez cada 15 s
const CHECK_EVERY = 1000;          // leer la cookie es barato; así la cuenta regresiva avanza de a 1 s
const REASON_KEY = 'fsc.logoutReason';
const ACTIVITY = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll', 'input'];

let onExpire = null;
let timer = null;
let lastWrite = 0;
let expiring = false;

function readCookie() {
  const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)`));
  return m ? Number(m[1]) : null;
}

function writeCookie(ts) {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${COOKIE}=${ts}; Max-Age=${Math.round(IDLE_MS / 1000)}; Path=/; SameSite=Strict${secure}`;
}

function clearCookie() {
  document.cookie = `${COOKIE}=; Max-Age=0; Path=/; SameSite=Strict`;
}

/** Milisegundos que quedan antes del cierre (0 si ya venció o no hay cookie). */
function remaining() {
  const last = readCookie();
  return last ? Math.max(0, last + IDLE_MS - Date.now()) : 0;
}

/** ¿La sesión guardada sigue dentro de los 30 minutos? (se usa al abrir la página) */
export function isSessionFresh() {
  return remaining() > 0;
}

function touch(force = false) {
  if (!onExpire || expiring) return;
  // Si el plazo ya venció (p. ej. el equipo estuvo dormido), un toque no revive la sesión.
  if (!force && remaining() <= 0) { check(); return; }
  const now = Date.now();
  if (!force && now - lastWrite < WRITE_EVERY) return;
  lastWrite = now;
  writeCookie(now);
  hideWarning();
}

const onActivity = () => {
  // Con el aviso en pantalla, solo el botón “Seguir conectado” cuenta como actividad
  // (para que no se renueve sola por un toque accidental en otra parte).
  if (!$('#idle-warn').hidden) return;
  touch();
};

function showWarning(ms) {
  const box = $('#idle-warn');
  $('#idle-secs').textContent = String(Math.ceil(ms / 1000));
  if (box.hidden) {
    box.hidden = false;
    $('#idle-stay').focus({ preventScroll: true });
  }
}

function hideWarning() {
  const box = $('#idle-warn');
  if (box && !box.hidden) box.hidden = true;
}

async function expire() {
  if (expiring) return;
  expiring = true;
  hideWarning();
  sessionStorage.setItem(REASON_KEY, 'idle');
  clearCookie();
  const fn = onExpire;
  stopIdle();
  try { await fn?.(); } finally { expiring = false; }
}

function check() {
  if (!onExpire || expiring) return;
  const ms = remaining();
  if (ms <= 0) return expire();
  if (ms <= WARN_MS) showWarning(ms);
  else hideWarning(); // otra pestaña tuvo actividad
}

/**
 * Empieza a vigilar la inactividad. `logout` se llama al vencer el plazo.
 * `fresh`: true justo después de iniciar sesión (cuenta como actividad).
 */
export function startIdle(logout, { fresh = false } = {}) {
  onExpire = logout;
  if (fresh || readCookie() === null) touch(true);
  if (timer) return;
  for (const ev of ACTIVITY) addEventListener(ev, onActivity, { passive: true, capture: true });
  // Al volver a la pestaña o despertar el teléfono, revisar de inmediato.
  document.addEventListener('visibilitychange', check);
  document.addEventListener('resume', check); // pestaña “congelada” por el sistema que vuelve
  addEventListener('pageshow', check);        // volver con el botón Atrás (caché del navegador)
  addEventListener('focus', check);
  timer = setInterval(check, CHECK_EVERY);
}

export function stopIdle() {
  onExpire = null;
  clearInterval(timer);
  timer = null;
  for (const ev of ACTIVITY) removeEventListener(ev, onActivity, { capture: true });
  document.removeEventListener('visibilitychange', check);
  document.removeEventListener('resume', check);
  removeEventListener('pageshow', check);
  removeEventListener('focus', check);
  hideWarning();
}

/** Al cerrar sesión a mano, borrar la cookie. */
export function forgetActivity() {
  clearCookie();
}

/** Devuelve (y borra) el motivo del último cierre automático, si lo hubo. */
export function takeLogoutReason() {
  const r = sessionStorage.getItem(REASON_KEY);
  sessionStorage.removeItem(REASON_KEY);
  return r;
}

export function initIdle() {
  $('#idle-stay').addEventListener('click', () => touch(true));
}
