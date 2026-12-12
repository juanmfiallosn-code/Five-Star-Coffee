// Exportación de reportes a Excel (.xlsx), CSV y PDF.
// Las librerías se cargan solo al exportar, para que la app abra rápido.
import { money, fmt, isoDate } from './ui.js';

const XLSX_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm';
const JSPDF_URL = 'https://cdn.jsdelivr.net/npm/jspdf@4.2.1/+esm';
const AUTOTABLE_URL = 'https://cdn.jsdelivr.net/npm/jspdf-autotable@5.0.9/+esm';

/**
 * @typedef {{key:string, label:string, type?:'text'|'num'|'money'|'signed'}} Column
 * @typedef {{title:string, subtitle?:string, filename:string, columns:Column[], rows:object[],
 *            landscape?:boolean}} Report
 * Filas especiales: { _style: 'group' | 'subtotal' | 'total', ... }
 */

export async function exportReport(format, report) {
  if (format === 'xlsx') return toXlsx(report);
  if (format === 'csv') return toCsv(report);
  if (format === 'pdf') return toPdf(report);
  throw new Error(`Formato no soportado: ${format}`);
}

const fileName = (base, ext) => `${base}-${isoDate()}.${ext}`;

function cellText(col, v) {
  if (v == null || v === '') return '';
  if (col.type === 'money') return money(v);
  if (col.type === 'num') return fmt(v);
  if (col.type === 'signed') return `${v > 0 ? '+' : v < 0 ? '-' : ''}${fmt(Math.abs(v))}`;
  return String(v);
}

/* ---------- Excel ---------- */
async function toXlsx({ title, subtitle, filename, columns, rows }) {
  const XLSX = await import(XLSX_URL);
  const aoa = [[title], [subtitle || ''], [], columns.map((c) => c.label)];
  for (const r of rows) {
    aoa.push(columns.map((c) => {
      const v = r[c.key];
      if (v == null || v === '') return '';
      if (c.type === 'money') return Math.round(Number(v) * 100) / 100;
      return c.type && c.type !== 'text' ? Math.round(Number(v) * 10000) / 10000 : String(v);
    }));
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = columns.map((c) => ({
    wch: Math.min(48, Math.max(c.label.length, ...rows.map((r) => cellText(c, r[c.key]).length)) + 2),
  }));
  // Formato numérico de moneda / decimales.
  const range = XLSX.utils.decode_range(ws['!ref']);
  columns.forEach((c, ci) => {
    if (!c.type || c.type === 'text') return;
    for (let r = 4; r <= range.e.r; r++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c: ci })];
      if (cell && cell.t === 'n') cell.z = c.type === 'money' ? '"L "#,##0.00' : '#,##0.###';
    }
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, title.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '));
  XLSX.writeFile(wb, fileName(filename, 'xlsx'));
}

/* ---------- CSV (UTF-8 con BOM para que Excel respete los acentos) ---------- */
function toCsv({ filename, columns, rows }) {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => esc(c.label)).join(',')];
  for (const r of rows) {
    lines.push(columns.map((c) => {
      const v = r[c.key];
      return esc(c.type && c.type !== 'text' && v !== '' && v != null ? round2(v, c.type) : v);
    }).join(','));
  }
  download(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), fileName(filename, 'csv'));
}
const round2 = (v, type) => (type === 'money' ? Number(v).toFixed(2) : String(Math.round(Number(v) * 10000) / 10000));

/* ---------- PDF ---------- */
async function toPdf({ title, subtitle, filename, columns, rows, landscape = true }) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import(JSPDF_URL), import(AUTOTABLE_URL)]);
  const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'letter' });
  const W = doc.internal.pageSize.getWidth();
  // Las fuentes estándar del PDF no traen algunos símbolos Unicode.
  const safe = (s) => String(s).replace(/[−–—]/g, '-').replace(/[≤]/g, '<=').replace(/[^\u0000-ÿ“”‘’•…€]/g, '');

  doc.setFillColor(196, 22, 28);
  doc.rect(0, 0, W, 56, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('times', 'bold');
  doc.setFontSize(18);
  doc.text(safe(`Five Star Coffee · ${title}`), 36, 34);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(safe(`Generado: ${new Date().toLocaleString('es-HN')}`), W - 36, 34, { align: 'right' });
  doc.setTextColor(35, 24, 21);
  if (subtitle) { doc.setFontSize(10); doc.text(safe(subtitle), 36, 76); }

  const body = rows.map((r) => columns.map((c) => safe(cellText(c, r[c.key]))));
  autoTable(doc, {
    startY: subtitle ? 88 : 72,
    head: [columns.map((c) => safe(c.label))],
    body,
    margin: { left: 36, right: 36 },
    styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 4, textColor: [35, 24, 21], lineColor: [229, 217, 204], lineWidth: 0.5 },
    headStyles: { fillColor: [31, 42, 68], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [249, 244, 238] },
    columnStyles: Object.fromEntries(columns.map((c, i) => [i,
      c.type === 'money' ? { halign: 'right', minCellWidth: 64 } : c.type && c.type !== 'text' ? { halign: 'right' } : {}])),
    didParseCell(data) {
      if (data.section !== 'body') return;
      const style = rows[data.row.index]?._style;
      if (style === 'group') Object.assign(data.cell.styles, { fillColor: [246, 239, 230], fontStyle: 'bold', textColor: [196, 22, 28] });
      if (style === 'subtotal') Object.assign(data.cell.styles, { fontStyle: 'bold' });
      if (style === 'total') Object.assign(data.cell.styles, { fontStyle: 'bold', fillColor: [31, 42, 68], textColor: 255 });
    },
    didDrawPage() {
      const H = doc.internal.pageSize.getHeight();
      doc.setFontSize(8);
      doc.setTextColor(111, 98, 90);
      doc.text(`Página ${doc.getNumberOfPages()}`, W - 36, H - 18, { align: 'right' });
    },
  });
  doc.save(fileName(filename, 'pdf'));
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Conecta un menú <details class="export" data-scope="..."> con su generador de reporte. */
export function wireExportMenu(details, buildReport, onError) {
  details.querySelectorAll('[data-export]').forEach((b) =>
    b.addEventListener('click', async () => {
      details.open = false;
      const report = buildReport();
      if (!report.rows.length) return onError?.(new Error('No hay datos para exportar.'));
      b.disabled = true;
      try {
        await exportReport(b.dataset.export, report);
      } catch (e) {
        onError?.(e.message?.includes('import') || e.message?.includes('fetch')
          ? new Error('No se pudo cargar la librería de exportación. Revisa la conexión a internet.')
          : e);
      } finally {
        b.disabled = false;
      }
    }),
  );
}
