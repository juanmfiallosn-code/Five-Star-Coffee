// Gráficas ligeras en SVG/HTML (sin librerías): barras agrupadas y barras horizontales.
import { el } from './ui.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

/** Máximo “redondo” para el eje (1, 2, 2.5, 5 × 10^n). */
function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

/** L 1,200 → “L 1.2 k” para el eje. */
export function shortMoney(v) {
  if (v >= 1000) return `L ${(v / 1000).toLocaleString('es-HN', { maximumFractionDigits: 1 })} k`;
  return `L ${Math.round(v).toLocaleString('es-HN')}`;
}

/**
 * Barras verticales agrupadas.
 * @param {HTMLElement} host
 * @param {{ data: object[], series: {key:string,label:string,color:string}[],
 *           label: (d:object)=>string, title: (d:object, s:object)=>string }} opts
 */
export function barChart(host, { data, series, label, title }) {
  const draw = () => {
    const W = Math.max(280, Math.floor(host.clientWidth));
    const H = 230;
    const m = { t: 10, r: 6, b: 28, l: 54 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const max = niceMax(Math.max(0, ...data.flatMap((d) => series.map((s) => Number(d[s.key]) || 0))));
    const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', class: 'chart-svg' });

    // Cuadrícula y eje Y (0, ¼, ½, ¾, máximo)
    for (let k = 0; k <= 4; k++) {
      const v = (max * k) / 4;
      const y = m.t + ih - (v / max) * ih;
      root.appendChild(svg('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, class: k ? 'grid' : 'axis' }));
      if (k % 2 === 0) {
        const t = svg('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', class: 'tick' });
        t.textContent = shortMoney(v);
        root.appendChild(t);
      }
    }

    const band = iw / Math.max(1, data.length);
    const groupW = Math.min(band * 0.74, 22 * series.length);
    const barW = groupW / series.length;
    const every = Math.max(1, Math.ceil(data.length / Math.max(1, Math.floor(iw / 54))));
    data.forEach((d, i) => {
      const x0 = m.l + band * i + (band - groupW) / 2;
      series.forEach((s, j) => {
        const v = Number(d[s.key]) || 0;
        const h = (v / max) * ih;
        const r = svg('rect', {
          x: x0 + j * barW + 0.5, y: m.t + ih - h, width: Math.max(1, barW - 1), height: Math.max(0, h),
          rx: Math.min(3, barW / 3), fill: s.color, class: 'bar',
        });
        const tt = svg('title');
        tt.textContent = title(d, s);
        r.appendChild(tt);
        root.appendChild(r);
      });
      if (i % every === 0) {
        const t = svg('text', { x: m.l + band * i + band / 2, y: H - 9, 'text-anchor': 'middle', class: 'tick' });
        t.textContent = label(d);
        root.appendChild(t);
      }
    });
    root.setAttribute('aria-label', series.map((s) => s.label).join(' y ') + ' por periodo');
    host.textContent = '';
    host.appendChild(root);
  };
  draw();
  host._ro?.disconnect();
  let lastW = host.clientWidth;
  host._ro = new ResizeObserver(() => {
    if (Math.abs(host.clientWidth - lastW) < 2) return;
    lastW = host.clientWidth;
    draw();
  });
  host._ro.observe(host);
}

/** Leyenda: ● Ventas  ● Merma */
export function legend(series) {
  const box = el('div', 'legend');
  for (const s of series) {
    const item = el('span');
    const dot = el('i');
    dot.style.background = s.color;
    item.append(dot, s.label);
    box.appendChild(item);
  }
  return box;
}

/**
 * Barras horizontales (ranking).
 * @param {{label:string, value:number, sub?:string}[]} rows
 * @param {(v:number)=>string} format
 */
export function hbars(rows, format, cls = '') {
  const box = el('div', `hbars ${cls}`);
  const max = Math.max(0, ...rows.map((r) => r.value)) || 1;
  for (const r of rows) {
    const row = el('div', 'hbar');
    const head = el('div', 'hbar-head');
    head.append(el('span', 'hbar-label', r.label), el('strong', null, format(r.value)));
    const track = el('div', 'hbar-track');
    const fill = el('span');
    fill.style.width = `${Math.max(2, (r.value / max) * 100)}%`;
    track.appendChild(fill);
    row.append(head, track);
    if (r.sub) row.appendChild(el('span', 'hbar-sub', r.sub));
    box.appendChild(row);
  }
  return box;
}
