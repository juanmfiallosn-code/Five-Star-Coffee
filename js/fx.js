// Microinteracciones: pestaña deslizante, botones magnéticos, menús que salen del botón,
// búsqueda desplegable y botón de “mantener para borrar”.
// Todo respeta “reducir movimiento” del sistema y funciona con teclado.
import { el } from './ui.js';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const finePointer = matchMedia('(hover: hover) and (pointer: fine)');

/* =========================================================
   1. Pestaña deslizante
   El borde que va hacia la nueva pestaña se mueve primero y el
   otro lo alcanza un instante después (efecto elástico).
   ========================================================= */
const sliders = new Set();

function slidingIndicator(container) {
  const ind = el('span', 'slide-ind');
  ind.setAttribute('aria-hidden', 'true');
  container.prepend(ind);
  container.classList.add('has-ind');
  let lastLeft = null;

  const update = (animate = true) => {
    const on = container.querySelector(':scope > button.on');
    if (!on || !on.offsetParent || !container.clientWidth) {
      ind.style.opacity = '0';
      lastLeft = null;
      return;
    }
    const left = on.offsetLeft;
    const right = container.clientWidth - left - on.offsetWidth;
    const instant = !animate || lastLeft === null || reduceMotion.matches;
    ind.classList.toggle('instant', instant);
    if (!instant && left !== lastLeft) {
      ind.classList.toggle('go-r', left > lastLeft);
      ind.classList.toggle('go-l', left < lastLeft);
    }
    Object.assign(ind.style, {
      opacity: '1',
      left: `${left}px`,
      right: `${right}px`,
      top: `${on.offsetTop}px`,
      height: `${on.offsetHeight}px`,
    });
    if (instant) void ind.offsetWidth; // aplicar sin transición
    lastLeft = left;
  };

  new MutationObserver(() => update(true))
    .observe(container, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
  new ResizeObserver(() => update(false)).observe(container);
  sliders.add(update);
  update(false);
}

/* =========================================================
   2. Botones magnéticos (solo con mouse)
   El botón se inclina suavemente hacia el cursor y vuelve con rebote.
   ========================================================= */
const MAGNETIC = 'button.pri, .x-btn, .waste-btn, .xs-btn, .export > summary, [data-magnetic]';
let magCurrent = null;

function releaseMagnet(b) {
  if (!b) return;
  b.classList.remove('mag-on');
  b.style.removeProperty('--mx');
  b.style.removeProperty('--my');
}

function initMagnetic() {
  document.addEventListener('pointermove', (ev) => {
    if (!finePointer.matches || reduceMotion.matches || ev.pointerType !== 'mouse') return;
    const b = ev.target.closest?.(MAGNETIC);
    if (b !== magCurrent) { releaseMagnet(magCurrent); magCurrent = b; }
    if (!b || b.disabled || b.getAttribute('aria-disabled')) return;
    const r = b.getBoundingClientRect();
    const dx = (ev.clientX - (r.left + r.width / 2)) / (r.width / 2);
    const dy = (ev.clientY - (r.top + r.height / 2)) / (r.height / 2);
    const max = Math.min(8, Math.max(4, r.width / 14));
    b.classList.add('mag-on');
    b.style.setProperty('--mx', `${(dx * max).toFixed(1)}px`);
    b.style.setProperty('--my', `${(dy * max * 0.6).toFixed(1)}px`);
  }, { passive: true });
  document.addEventListener('pointerleave', () => { releaseMagnet(magCurrent); magCurrent = null; });
}

/* =========================================================
   3. Menús que salen del botón (<details class="export">)
   Animación de apertura y cierre, uno abierto a la vez,
   se cierran al tocar fuera o con Escape.
   ========================================================= */
export function closeMenu(details, animate = true) {
  if (!details?.open || details.classList.contains('closing')) return;
  const menu = details.querySelector('.menu');
  if (!animate || reduceMotion.matches || !menu) { details.open = false; return; }
  details.classList.add('closing');
  const done = () => { details.classList.remove('closing'); details.open = false; };
  menu.addEventListener('animationend', done, { once: true });
  setTimeout(done, 260); // por si la animación no corre
}

function numberItems(details) {
  const shown = [...details.querySelectorAll('.menu > *')].filter((x) => x.offsetParent !== null);
  shown.forEach((x, i) => {
    x.style.setProperty('--i', i);
    if (x.classList.contains('menu-sep')) x.classList.toggle('first', i === 0);
  });
}

/**
 * Coloca el menú dentro de la pantalla: lo corre a la izquierda o derecha si no cabe
 * y lo abre hacia arriba si abajo no hay espacio (por ejemplo, sobre la barra inferior).
 */
function placeMenu(d) {
  const menu = d.querySelector(':scope > .menu');
  const summary = d.querySelector(':scope > summary');
  if (!menu || !summary) return;
  const st = menu.style;
  st.left = st.right = st.top = st.bottom = st.maxHeight = st.transformOrigin = '';
  menu.classList.remove('up');
  st.animation = 'none'; // medir sin la escala inicial de la animación
  const M = 8;
  const vw = document.documentElement.clientWidth;
  const nav = document.querySelector('.tabs');
  const navTop = nav && getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().top : innerHeight;
  const floor = Math.min(innerHeight, navTop) - M;
  const s = summary.getBoundingClientRect();
  const r = menu.getBoundingClientRect();

  // Horizontal: que no se salga por ningún lado.
  const left = Math.min(Math.max(r.left, M), Math.max(M, vw - M - r.width));
  if (Math.abs(left - r.left) > 0.5) {
    st.right = `${parseFloat(getComputedStyle(menu).right) - (left - r.left)}px`;
  }

  // Vertical: abajo si cabe; si no, donde haya más espacio (con scroll interno si hace falta).
  let up = false;
  if (r.bottom > floor) {
    const above = s.top - M - 6;
    const below = floor - s.bottom - 6;
    if (above > below) {
      up = true;
      st.top = 'auto';
      st.bottom = 'calc(100% + 6px)';
      if (r.height > above) st.maxHeight = `${above}px`;
    } else {
      st.maxHeight = `${Math.max(below, 120)}px`;
    }
  }
  menu.classList.toggle('up', up);
  const ox = Math.min(Math.max(s.left + s.width / 2 - left, 14), r.width - 14);
  st.transformOrigin = `${Math.round(ox)}px ${up ? '100%' : '0'}`;
  void menu.offsetWidth;
  st.animation = '';
}

function openMenu(d) {
  d.open = true;
  numberItems(d);
  placeMenu(d);
}

function initMenus() {
  // Si la pantalla gira o cambia de tamaño, cerrar menús abiertos (su posición ya no sirve).
  // (Solo si cambia el ancho: en el celular el alto cambia al abrir el teclado o al ocultarse la barra del navegador.)
  let lastWidth = innerWidth;
  addEventListener('resize', () => {
    if (innerWidth === lastWidth) return;
    lastWidth = innerWidth;
    document.querySelectorAll('details.export[open]').forEach((x) => closeMenu(x, false));
  });

  document.addEventListener('click', (ev) => {
    const summary = ev.target.closest('details.export > summary');
    const openOnes = [...document.querySelectorAll('details.export[open]')];
    if (summary) {
      const d = summary.parentElement;
      openOnes.filter((x) => x !== d).forEach((x) => closeMenu(x));
      ev.preventDefault();
      if (d.open) closeMenu(d);
      else if (!summary.hasAttribute('aria-disabled')) openMenu(d);
      return;
    }
    // Un clic en una opción o fuera del menú lo cierra.
    for (const d of openOnes) {
      const item = ev.target.closest('.menu button, .menu a');
      if (!d.contains(ev.target) || (item && d.contains(item))) closeMenu(d);
    }
  });
  document.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (d.matches?.('details.export') && d.open) {
      numberItems(d);
      d.querySelector('summary')?.setAttribute('aria-expanded', 'true');
    } else if (d.matches?.('details.export')) {
      d.querySelector('summary')?.setAttribute('aria-expanded', 'false');
    }
  }, true);
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const d = document.querySelector('details.export[open]');
    if (d) { closeMenu(d); d.querySelector('summary')?.focus(); }
  });
}

/** Menú “⋯” creado por código. items: [{label, onClick, danger?, sep?}] */
export function menuButton(label, items, { ariaLabel, cls = '' } = {}) {
  const d = el('details', `export mini ${cls}`.trim());
  const s = el('summary', null, label);
  if (ariaLabel) s.setAttribute('aria-label', ariaLabel);
  const menu = el('div', 'menu');
  for (const it of items) {
    if (it.sep) { menu.appendChild(el('div', 'menu-sep', it.sep)); continue; }
    const b = el('button', it.danger ? 'danger' : null, it.label);
    b.type = 'button';
    b.addEventListener('click', () => it.onClick?.());
    menu.appendChild(b);
  }
  d.append(s, menu);
  return d;
}

/* =========================================================
   4. Búsqueda desplegable
   Una lupa que se abre en un campo de búsqueda. Se cierra sola
   si queda vacía; Escape la limpia y la cierra.
   ========================================================= */
const searches = [];

export function expandSearch(box) {
  const input = box.querySelector('input');
  const btn = box.querySelector('.xs-btn');
  const row = box.closest('.xs-row') || box.parentElement;
  const set = (open) => {
    box.classList.toggle('open', open);
    row.classList.toggle('searching', open);
    btn.setAttribute('aria-expanded', String(open));
    input.tabIndex = open ? 0 : -1;
  };
  const isOpen = () => box.classList.contains('open');
  const open = () => { if (!isOpen()) set(true); input.focus({ preventScroll: true }); };
  btn.addEventListener('click', () => (isOpen() && !input.value ? (set(false), btn.focus()) : open()));
  input.addEventListener('blur', () => setTimeout(() => {
    if (!input.value.trim() && !box.contains(document.activeElement)) set(false);
  }, 150));
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    ev.stopPropagation();
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    set(false);
    btn.focus();
  });
  set(Boolean(input.value));
  const api = { box, open, sync: () => set(Boolean(input.value) || document.activeElement === input) };
  searches.push(api);
  return api;
}

// “/” abre la búsqueda visible (como en muchas apps de escritorio).
document.addEventListener('keydown', (ev) => {
  if (ev.key !== '/' || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (ev.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
  const s = searches.find((x) => x.box.offsetParent !== null);
  if (s) { ev.preventDefault(); s.open(); }
});

/* =========================================================
   5. Mantener para borrar
   Hay que dejar presionado el botón hasta que se llene.
   Soltar antes cancela. Teclado: mantener Espacio o Enter.
   ========================================================= */
export function holdButton({ label, holding = 'Sigue presionando…', busy = 'Borrando…', ms = 1600, onConfirm }) {
  const b = el('button', 'hold-btn');
  b.type = 'button';
  b.style.setProperty('--hold', `${ms}ms`);
  // Dos capas con el mismo texto: rojo sobre blanco y blanco sobre el relleno rojo.
  const text = el('span', 'hold-lbl', label);
  const fillText = el('span', 'hold-lbl', label);
  const fill = el('span', 'hold-fill');
  fill.appendChild(fillText);
  new MutationObserver(() => { fillText.textContent = text.textContent; })
    .observe(text, { childList: true, characterData: true, subtree: true });
  const hint = el('span', 'hold-hint', 'Mantén presionado para confirmar');
  fill.setAttribute('aria-hidden', 'true');
  b.append(text, fill);
  b.setAttribute('aria-description', 'Mantén presionado para confirmar');
  let timer = null;
  let running = false;

  const reset = () => {
    clearTimeout(timer);
    timer = null;
    b.classList.remove('holding');
    if (!running) text.textContent = label;
  };
  const start = () => {
    if (b.disabled || running || timer) return;
    b.classList.remove('nudge');
    b.classList.add('holding');
    text.textContent = holding;
    timer = setTimeout(async () => {
      timer = null;
      running = true;
      b.classList.remove('holding');
      b.classList.add('done');
      text.textContent = busy;
      b.disabled = true;
      navigator.vibrate?.(30);
      try {
        await onConfirm?.();
      } finally {
        running = false;
        b.classList.remove('done');
        b.disabled = false;
        text.textContent = label;
      }
    }, ms);
  };
  const cancel = (ev) => {
    if (!timer) return;
    const wasQuick = ev?.type === 'pointerup' || ev?.type === 'keyup';
    reset();
    if (wasQuick) { // soltó antes de tiempo: recordar cómo se usa
      void b.offsetWidth;
      b.classList.add('nudge');
      b.after(hint);
      setTimeout(() => hint.remove(), 2200);
    }
  };

  b.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    b.setPointerCapture?.(ev.pointerId);
    start();
  });
  b.addEventListener('pointerup', cancel);
  b.addEventListener('pointercancel', cancel);
  b.addEventListener('lostpointercapture', cancel);
  b.addEventListener('keydown', (ev) => {
    if ((ev.key === ' ' || ev.key === 'Enter') && !ev.repeat) { ev.preventDefault(); start(); }
  });
  b.addEventListener('keyup', (ev) => { if (ev.key === ' ' || ev.key === 'Enter') cancel(ev); });
  b.addEventListener('blur', () => cancel());
  b.addEventListener('contextmenu', (ev) => ev.preventDefault());
  b.addEventListener('animationend', () => b.classList.remove('nudge'));
  return b;
}

/* ========================================================= */
export function initFx() {
  document.querySelectorAll('.tabs, .seg').forEach(slidingIndicator);
  // Al cambiar de rol se ocultan o muestran pestañas: recolocar el indicador.
  new MutationObserver(() => sliders.forEach((u) => u(false)))
    .observe(document.body, { attributes: true, attributeFilter: ['class'] });
  addEventListener('load', () => sliders.forEach((u) => u(false)));
  document.fonts?.ready.then(() => sliders.forEach((u) => u(false)));
  initMagnetic();
  initMenus();
}
