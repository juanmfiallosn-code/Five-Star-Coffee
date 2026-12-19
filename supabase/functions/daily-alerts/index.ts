// Supabase Edge Function: envía cada mañana el resumen de alertas por correo.
//
// Se ejecuta cada hora (pg_cron, ver README) y envía a las sucursales cuya hora
// configurada en ⚙ Ajustes → Alertas coincide con la hora actual de Honduras
// y que aún no recibieron el resumen hoy.
//
// Secretos necesarios (Supabase → Edge Functions → Secrets):
//   RESEND_API_KEY  → clave de https://resend.com (servicio de correo)
//   ALERTS_FROM     → remitente verificado en Resend, ej. "Five Star Coffee <alertas@tudominio.com>"
//   CRON_SECRET     → texto secreto que debe venir en el encabezado x-cron-secret
//                     (la anon key es pública: sin esto, cualquiera podría disparar correos)
//   ALERTS_TZ       → opcional, zona horaria (por defecto America/Tegucigalpa)
// SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los pone Supabase automáticamente.
import { createClient } from 'npm:@supabase/supabase-js@2';

const TZ = Deno.env.get('ALERTS_TZ') ?? 'America/Tegucigalpa';
const money = (n: number) =>
  `L ${Number(n || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (n: number) => Number(n || 0).toLocaleString('es-HN', { maximumFractionDigits: 3 });
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

type Item = { name: string; code: string; unit?: string; quantity?: number; min?: number; supplier?: string; expires_at?: string };
type Digest = {
  branch: string; date: string; out: Item[]; low: Item[]; expired: Item[]; soon: Item[];
  open_orders: number; yesterday: { venta: number; merma: number; compra: number };
};

function section(title: string, color: string, rows: string[]) {
  if (!rows.length) return '';
  return `<h3 style="margin:18px 0 6px;color:${color};font:600 16px Georgia,serif">${title} (${rows.length})</h3>
    <ul style="margin:0;padding-left:18px;color:#231815">${rows.map((r) => `<li style="margin:3px 0">${r}</li>`).join('')}</ul>`;
}

function html(d: Digest) {
  const total = d.out.length + d.low.length + d.expired.length + d.soon.length;
  return `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:auto;background:#fff;border:1px solid #e5d9cc;border-radius:14px;overflow:hidden">
  <div style="background:#c4161c;color:#fff;padding:18px 20px">
    <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;opacity:.85">Five Star Coffee · ${esc(d.branch)}</div>
    <div style="font:600 22px Georgia,serif;margin-top:4px">Resumen del ${esc(d.date)}</div>
  </div>
  <div style="padding:6px 20px 20px">
    ${total ? '' : '<p style="color:#15803d;font-weight:600">✅ Sin alertas de stock ni vencimientos.</p>'}
    ${section('🔴 Agotados', '#c4161c', d.out.map((x) => `${esc(x.name)}${x.supplier ? ` <span style="color:#6f625a">(${esc(x.supplier)})</span>` : ''}`))}
    ${section('🟠 Stock bajo', '#b45309', d.low.map((x) => `${esc(x.name)}: ${qty(x.quantity!)} ${esc(x.unit)} <span style="color:#6f625a">(mín. ${qty(x.min!)})</span>`))}
    ${section('⛔ Vencidos', '#c4161c', d.expired.map((x) => `${esc(x.name)} <span style="color:#6f625a">(${esc(x.expires_at)})</span>`))}
    ${section('⏳ Por vencer', '#b45309', d.soon.map((x) => `${esc(x.name)} <span style="color:#6f625a">(${esc(x.expires_at)})</span>`))}
    <h3 style="margin:18px 0 6px;color:#1f2a44;font:600 16px Georgia,serif">Ayer</h3>
    <table style="width:100%;border-collapse:collapse;font-size:14px">
      <tr><td style="padding:4px 0">Consumo por ventas</td><td style="text-align:right">${money(d.yesterday?.venta)}</td></tr>
      <tr><td style="padding:4px 0;color:#c4161c">Merma</td><td style="text-align:right;color:#c4161c">${money(d.yesterday?.merma)}</td></tr>
      <tr><td style="padding:4px 0">Compras</td><td style="text-align:right">${money(d.yesterday?.compra)}</td></tr>
    </table>
    ${d.open_orders ? `<p style="margin-top:14px">🚚 Pedidos en camino: <strong>${d.open_orders}</strong></p>` : ''}
  </div>
</div>`;
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) return new Response('No autorizado', { status: 401 });
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const from = Deno.env.get('ALERTS_FROM');
  if (!resendKey || !from) return new Response('Faltan los secretos RESEND_API_KEY o ALERTS_FROM', { status: 500 });

  // ?force=1 envía ya a todas las sucursales activas (útil para probar).
  const force = new URL(req.url).searchParams.get('force') === '1';
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(now));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(now); // YYYY-MM-DD

  const { data: settings, error } = await supabase.from('alert_settings').select('*').eq('enabled', true);
  if (error) return new Response(error.message, { status: 500 });

  const results: string[] = [];
  for (const s of settings ?? []) {
    if (!s.emails?.length) continue;
    if (!force && (s.send_hour !== hour || s.last_sent_on === today)) continue;
    const { data: digest, error: e2 } = await supabase.rpc('alert_digest', { p_branch: s.branch_id, p_tz: TZ });
    if (e2) { results.push(`${s.branch_id}: ${e2.message}`); continue; }
    const d = digest as Digest;
    const alerts = d.out.length + d.low.length + d.expired.length;
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: s.emails,
        subject: `${alerts ? `⚠ ${alerts} alerta${alerts === 1 ? '' : 's'}` : '✅ Todo en orden'} · ${d.branch} · ${d.date}`,
        html: html(d),
      }),
    });
    if (res.ok) {
      await supabase.from('alert_settings').update({ last_sent_on: today }).eq('branch_id', s.branch_id);
      results.push(`${d.branch}: enviado a ${s.emails.length}`);
    } else {
      results.push(`${d.branch}: error ${res.status} ${await res.text()}`);
    }
  }
  return new Response(JSON.stringify({ hour, today, results }), { headers: { 'Content-Type': 'application/json' } });
});
