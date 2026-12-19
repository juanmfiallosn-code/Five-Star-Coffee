# Five Star Coffee · Inventario de insumos

Sistema web interno para el personal y encargados: controla el stock de insumos de la cafetería (café en grano, chocolate, leche, jarabes, desechables…) por sucursal o bodega. Está pensado para usarse desde el celular y requiere iniciar sesión.

Es un sitio estático (HTML + CSS + JavaScript con módulos ES), sin paso de compilación. Usa Supabase para la autenticación, la base de datos, las fotos y la sincronización en tiempo real.

## Estructura

```
index.html                 Vista única: login + pestañas + modales
css/styles.css             Estilos (identidad visual de Five Star, mobile-first)
js/config.js               Variables de entorno, unidades, categorías, motivos y umbrales de alerta
js/supabase-service.js     Capa de datos: auth, CRUD, movimientos, recetas, ventas, Storage, Realtime
js/state.js                Estado compartido y reglas (roles, stock bajo, vencimientos, valor, food cost)
js/app.js                  Arranque, sesión, rol del usuario, sucursales, tiempo real y pestañas
js/inventory.js            Pestaña Inventario: KPIs, filtros, tarjetas y editor de insumos
js/movement-modal.js       Compra / Merma / Traslado / Ajuste
js/count-view.js           Conteo físico guiado
js/sales-view.js           Pestaña Ventas: ticket, recetas, precio y margen
js/purchases-view.js       Pestaña Compras: por pedir y pedidos a proveedores
js/reports-view.js         Pestaña Reportes: gráficas, consumo teórico vs. real y márgenes
js/movements-view.js       Pestaña Historial (kardex)
js/settings.js             ⚙ Ajustes: equipo (roles) y alertas; resumen del día
js/charts.js               Gráficas en SVG (sin librerías)
js/export.js               Exportación a Excel, CSV y PDF
js/ui.js                   Utilidades de interfaz
js/fx.js                   Microinteracciones: pestaña deslizante, botones magnéticos, menús, búsqueda desplegable, mantener para borrar
js/purge.js                Borrar historial de un periodo (solo administrador)
js/idle.js                 Cierre de sesión tras 30 min sin actividad (cookie fsc_actividad)
assets/                    Logo e imagen por defecto de los insumos
supabase/schema.sql        Esquema completo para una instalación nueva
supabase/migrations/       Cambios para una base de datos que ya existe (002, 003, 004…)
supabase/functions/        Función de correo diario (daily-alerts)
scripts/generate-env.sh    Genera env.js a partir de las variables de entorno
```

## Puesta en marcha

1. **Base de datos:** en Supabase, abre *SQL Editor*, pega `supabase/schema.sql` y ejecútalo. Crea todas las tablas, las políticas de seguridad, las funciones, el bucket público `insumos` y una sucursal inicial.
   - **Si ya tenías la base de datos creada**, ejecuta solo las migraciones que falten, en orden: `002_eliminar_sucursal.sql`, `003_control_operativo.sql`, `004_equipo_y_control.sql` y `005_borrar_historial.sql` (carpeta `supabase/migrations/`). Todas se pueden ejecutar más de una vez sin problema.
   - **Al ejecutar la 004 por primera vez, todos los usuarios que ya existen quedan como Administrador** (para que nadie pierda el acceso). Después, en la app → **⚙ Ajustes → Equipo**, asigna a cada persona su rol y sus sucursales.
2. **Usuarios del personal:** en *Authentication → Users*, crea o invita a cada empleado. Al entrar por primera vez verá “Tu usuario aún no tiene acceso” hasta que un administrador le asigne un rol en **⚙ Ajustes → Equipo**. Recomendado: en *Authentication → Providers → Email*, desactiva los registros públicos (*Allow new users to sign up*) para que solo entren las cuentas que tú crees.
3. **Conexión a Supabase (`env.js`):** la URL del proyecto y la *anon key* están en `env.js`, que se publica junto con la página en GitHub Pages. Si cambias de proyecto de Supabase, edita ese archivo con los valores de *Project Settings → API*, o regenéralo desde variables de entorno con `./scripts/generate-env.sh` (lee `SUPABASE_URL` y `SUPABASE_ANON_KEY`, o un archivo `.env` basado en `.env.example`).

4. **Probar localmente** (los módulos ES necesitan un servidor, no basta con abrir el archivo):

   ```bash
   python3 -m http.server 8080
   ```

5. **Alertas por correo (opcional):** ver “Alertas automáticas” más abajo.

La *anon key* de Supabase está hecha para usarse en el navegador, por eso puede estar en `env.js` y en el repositorio. Lo que protege los datos son las políticas RLS: sin sesión iniciada no se puede leer ni modificar nada. **Nunca** pongas la *service_role key* en `env.js` ni en ningún archivo del sitio.

## Funciones

- **Cierre por inactividad:** si nadie toca la app durante 30 minutos, la sesión se cierra sola. Un minuto antes aparece “¿Sigues ahí?” con un botón para seguir conectado. La actividad en cualquier pestaña cuenta para todas, y si se vuelve a abrir la página después de 30 minutos pide entrar de nuevo. Se controla con la cookie `fsc_actividad` (solo guarda la hora de la última actividad); el tiempo se cambia en `IDLE_MINUTES` de `js/idle.js`.

### Roles del equipo
| Rol | Qué puede hacer |
| --- | --- |
| **Barista** | Ve el inventario de sus sucursales (sin costos), registra ventas y mermas. |
| **Encargado** | Además: compras, pedidos a proveedores, traslados, ajustes, conteos físicos, + / − y reportes de consumo. |
| **Administrador** | Todo: insumos, costos, recetas y precios, márgenes, sucursales, equipo y alertas. Ve todas las sucursales. |

Los permisos se aplican en la base de datos (RLS y funciones con control de rol), no solo en la pantalla.

### Inventario
- Selector de sucursal o bodega (crear y eliminar con advertencia). Cada una tiene su stock.
- **KPIs:** valor total del inventario (cantidad × costo unitario), stock bajo, agotados, por vencer y vencidos. Tocar un KPI filtra la lista.
- Filtros rápidos por **categoría** (Café en grano, Café molido, Lácteos, Jarabes, Vasos y tapas, Panadería, Limpieza) y búsqueda por nombre, código o proveedor.
- Tarjetas con foto, código, categoría, proveedor, estado, vencimiento, valor y botones − / +.
- **Colores:** verde = óptimo · ámbar = stock bajo o próximo a vencer (5 días, configurable en `js/config.js`) · rojo = agotado o vencido.
- **Stock mínimo** por insumo: al llegar a ese nivel se marca “Stock bajo”; en 0, “Agotado”.
- Campos por insumo: código, nombre, descripción, categoría, proveedor, unidad, costo unitario, stock mínimo, fecha de vencimiento y foto.

- **Conteo físico guiado** (⋯ Más → Conteo físico): lista todos los insumos por categoría para escribir lo contado, con barra de progreso y opción “a ciegas”. Lo escrito se guarda en el teléfono aunque se cierre. Al final muestra las diferencias con su costo (faltante / sobrante) y se confirma todo de una vez.

### Movimientos
- **Compra:** suma stock y recalcula el **costo promedio ponderado**: (stock × costo actual + compra × precio pagado) ÷ stock total. El historial guarda el precio pagado en cada compra.
- **Merma:** acceso rápido “Registrar merma”, con causa (caducado, derrame, error de preparación…) y la pérdida económica calculada.
- **Traslado** entre sucursales (si el insumo no existe en el destino, se crea).
- **Ajuste** por conteo físico.
- **Kardex inmutable:** cada cambio de stock (incluidos + / −, ventas y ediciones) queda registrado por la base de datos con fecha y hora, usuario, cantidad, stock resultante, motivo y costo. Nadie puede editarlo. Solo el administrador puede **borrar un periodo completo** (Historial o Reportes → ⋯ Más → Borrar…): se muestra cuántos registros se borrarán y hay que **mantener presionado** el botón para confirmar. El stock actual no cambia y cada borrado queda anotado en la tabla `history_purges`.

### Ventas y recetas
- **Escandallo:** cada producto del menú lista los insumos y cantidades que consume (ej. Latte = 18 g de café + 200 ml de leche + 1 vaso). Las unidades se convierten solas (g ↔ lb ↔ kg ↔ oz, ml ↔ L ↔ galones).
- Cada receta tiene **precio de venta** y muestra su costo, su margen y su **food cost** (costo ÷ precio): verde hasta 30 %, ámbar hasta 38 %, rojo más (configurable en `js/config.js`).
- Cada receta muestra cuántas se pueden preparar con el stock actual.
- **Registrar venta:** al confirmar el ticket se descuentan automáticamente los insumos. Si falta stock, la venta se registra igual, el insumo queda en 0 y aparece un aviso.
- Las recetas usan el código del insumo, así una misma receta sirve en todas las sucursales.

### Compras
- **Por pedir:** insumos con stock bajo o agotados, agrupados por proveedor, con la cantidad sugerida (para llegar a 2 × el mínimo, configurable) y el costo estimado. La cantidad se puede editar. “Copiar” deja el texto listo para WhatsApp o correo.
- **Pedidos a proveedores:** “Crear pedido” convierte la lista en un pedido numerado (*En camino*). Lo pedido deja de aparecer en “Por pedir” para no pedirlo dos veces. Al llegar la mercadería, **Recibir** permite anotar lo que llegó y el precio pagado (avisa si el precio subió); entra al inventario como Compra. Se puede recibir en parte, cerrar o cancelar.

### Reportes
- **Resumen:** consumo por ventas, merma y compras del periodo; gráfica de consumo y merma por día o semana; merma por causa, por turno (mañana / tarde / noche) e insumos con más merma.
- **Consumo real (teórico vs. real):** por insumo, lo que debió gastarse según las ventas y recetas frente a lo que realmente se gastó (ventas + merma + faltantes de los conteos). La diferencia en % y en lempiras señala porciones grandes, mermas no registradas o pérdidas.
- **Márgenes** (solo administradores): unidades vendidas, ventas, costo, margen y food cost por producto.
- Periodos: 7 / 30 / 90 días, este mes, mes anterior o fechas personalizadas.
- **Exportar** a Excel (.xlsx), CSV y PDF: inventario, lista de compras, pedidos, historial y cada reporte.

### Alertas automáticas
- **Resumen del día** (⋯ Más → Compartir resumen del día): agotados, stock bajo, vencidos, por vencer, consumo y merma de ayer y pedidos en camino, listo para compartir por WhatsApp.
- **Correo diario:** en **⚙ Ajustes → Alertas** se activa por sucursal, con los correos y la hora. El envío lo hace la función `supabase/functions/daily-alerts`, que hay que instalar una vez:
  1. Crea una cuenta en [Resend](https://resend.com), verifica tu dominio y copia la API key.
  2. Instala la función con la [CLI de Supabase](https://supabase.com/docs/guides/cli):
     ```bash
     supabase functions deploy daily-alerts --project-ref <tu-proyecto>
     supabase secrets set RESEND_API_KEY=<clave> ALERTS_FROM="Five Star Coffee <alertas@tudominio.com>" CRON_SECRET=<inventa-un-texto-largo> --project-ref <tu-proyecto>
     ```
  3. Prográmala cada hora en *SQL Editor* (activa antes las extensiones `pg_cron` y `pg_net` en *Database → Extensions*):
     ```sql
     select cron.schedule('fsc-daily-alerts', '0 * * * *', $$
       select net.http_post(
         url := 'https://<tu-proyecto>.supabase.co/functions/v1/daily-alerts',
         headers := jsonb_build_object('Authorization', 'Bearer <tu-anon-key>', 'x-cron-secret', '<el-mismo-texto>')
       );
     $$);
     ```
  4. Para probar sin esperar a la hora, llama a `https://<tu-proyecto>.supabase.co/functions/v1/daily-alerts?force=1` con los mismos encabezados (por ejemplo con `curl -H "Authorization: Bearer …" -H "x-cron-secret: …"`).
