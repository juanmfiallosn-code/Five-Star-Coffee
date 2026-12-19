# Five Star Coffee · Inventario interno — notas para Claude

## Proyecto
- Sitio estático (HTML + ES modules, sin build) publicado en GitHub Pages desde `main`.
- Backend: Supabase (Postgres con RLS, funciones RPC `security definer` con control de rol, Storage, Realtime).
- `env.js` define `window.__ENV__` (SUPABASE_URL, SUPABASE_ANON_KEY).
- Roles: barista < encargado < admin (tabla `staff`, funciones `fsc_can` / `fsc_require`).
  En la interfaz, `data-min="encargado|admin"` oculta lo que el rol no puede usar.
- Cambios de base de datos: nueva migración numerada en `supabase/migrations/` (idempotente)
  y añadir lo mismo al final de `supabase/schema.sql`. Última: `005_borrar_historial.sql`.
- Al subir cambios de CSS/JS, subir también el `?v=N` de `css/styles.css` y `js/app.js` en `index.html`.
- Cierre de sesión por inactividad: `js/idle.js` (30 min, cookie `fsc_actividad`, aviso 1 min antes).
- El usuario autorizó trabajar y hacer push directo en `main`.
- Idioma con el usuario: español. Prioriza interfaz limpia, ordenada y mobile-first.

## PENDIENTE PRÓXIMO: conectar con la app de cobro (POS) de la cafetería
El usuario quiere conectar pronto esta base de datos con la app que usan para cobrar,
para que cada venta de la caja descuente sola los insumos según la receta.

Antes de empezar, pedir al usuario:
1. Nombre de la app de cobro y su plan (¿tiene API / webhooks? algunas solo en planes pagados).
2. Una clave de API generada por el dueño (guardarla como secreto de Supabase, nunca en el front).
3. Lista de productos de la caja → receta correspondiente (incluye variantes/modificadores:
   tamaño, tipo de leche, shot extra).
4. Qué tienda/caja del POS corresponde a cada sucursal.

Plan técnico propuesto:
- Edge Function en Supabase (como `supabase/functions/daily-alerts`) que reciba webhooks
  del POS (verificando firma) o, si no hay webhooks, consulte ventas cada pocos minutos con pg_cron.
- Registrar cada venta con la lógica de `register_sale` (descuenta insumos por receta y
  deja el movimiento en el kardex con motivo "venta").
- Idempotencia: guardar el ID de ticket del POS (columna única) para no descontar dos veces.
- Devoluciones/anulaciones: revertir la venta (regresar insumos).
- Tabla de mapeo producto POS → receta, editable en ⚙ Ajustes, con aviso de productos sin receta.
- En sucursales conectadas, la pestaña Ventas debería quedar solo de consulta para evitar doble conteo.
- Recomendar 1–2 semanas en paralelo comparando caja vs. inventario antes de confiar al 100 %.
