# Five Star Coffee · Inventario de insumos

Sistema web interno para el personal y encargados: controla el stock de insumos de la cafetería (café en grano, chocolate, leche, jarabes, desechables…) por sucursal o bodega. Está pensado para usarse desde el celular y requiere iniciar sesión.

Es un sitio estático (HTML + CSS + JavaScript con módulos ES), sin paso de compilación. Usa Supabase para la autenticación, la base de datos, las fotos y la sincronización en tiempo real.

## Estructura

```
index.html                 Vista única: login + inventario + modal de insumo
css/styles.css             Estilos (identidad visual de Five Star, mobile-first)
js/config.js               Variables de entorno, unidades, categorías, motivos y umbrales de alerta
js/supabase-service.js     Capa de datos: auth, CRUD, movimientos, recetas, ventas, Storage, Realtime
js/state.js                Estado compartido y reglas (stock bajo, vencimientos, valor, conversiones)
js/app.js                  Arranque, sesión, sucursales, tiempo real y pestañas
js/inventory.js            Pestaña Inventario: KPIs, filtros, tarjetas y editor de insumos
js/movement-modal.js       Compra / Merma / Traslado / Ajuste
js/sales-view.js           Pestaña Ventas y recetas (escandallo)
js/movements-view.js       Pestaña Movimientos (kardex)
js/purchases-view.js       Pestaña Compras (lista sugerida por proveedor)
js/export.js               Exportación a Excel, CSV y PDF
js/ui.js                   Utilidades de interfaz
assets/                    Logo e imagen por defecto de los insumos
supabase/schema.sql        Esquema completo para una instalación nueva
supabase/migrations/       Cambios para una base de datos que ya existe (002, 003…)
scripts/generate-env.sh    Genera env.js a partir de las variables de entorno
```

## Puesta en marcha

1. **Base de datos:** en Supabase, abre *SQL Editor*, pega `supabase/schema.sql` y ejecútalo. Crea todas las tablas, las políticas de seguridad, las funciones, el bucket público `insumos` y una sucursal inicial.
   - **Si ya tenías la base de datos creada**, ejecuta solo las migraciones que falten, en orden: `supabase/migrations/002_eliminar_sucursal.sql` y `supabase/migrations/003_control_operativo.sql`. Todas se pueden ejecutar más de una vez sin problema.
2. **Usuarios del personal:** en *Authentication → Users*, crea o invita a cada empleado. Recomendado: en *Authentication → Providers → Email*, desactiva los registros públicos (*Allow new users to sign up*) para que solo entren las cuentas que tú crees.
3. **Conexión a Supabase (`env.js`):** la URL del proyecto y la *anon key* están en `env.js`, que se publica junto con la página en GitHub Pages. Si cambias de proyecto de Supabase, edita ese archivo con los valores de *Project Settings → API*, o regenéralo desde variables de entorno con `./scripts/generate-env.sh` (lee `SUPABASE_URL` y `SUPABASE_ANON_KEY`, o un archivo `.env` basado en `.env.example`).

4. **Probar localmente** (los módulos ES necesitan un servidor, no basta con abrir el archivo):

   ```bash
   python3 -m http.server 8080
   ```

La *anon key* de Supabase está hecha para usarse en el navegador, por eso puede estar en `env.js` y en el repositorio. Lo que protege los datos son las políticas RLS: sin sesión iniciada no se puede leer ni modificar nada. **Nunca** pongas la *service_role key* en `env.js` ni en ningún archivo del sitio.

## Funciones

### Inventario
- Selector de sucursal o bodega (crear y eliminar con advertencia). Cada una tiene su stock.
- **KPIs:** valor total del inventario (cantidad × costo unitario), stock bajo, agotados, por vencer y vencidos. Tocar un KPI filtra la lista.
- Filtros rápidos por **categoría** (Café en grano, Café molido, Lácteos, Jarabes, Vasos y tapas, Panadería, Limpieza) y búsqueda por nombre, código o proveedor.
- Tarjetas con foto, código, categoría, proveedor, estado, vencimiento, valor y botones − / +.
- **Colores:** verde = óptimo · ámbar = stock bajo o próximo a vencer (5 días, configurable en `js/config.js`) · rojo = agotado o vencido.
- **Stock mínimo** por insumo: al llegar a ese nivel se marca “Stock bajo”; en 0, “Agotado”.
- Campos por insumo: código, nombre, descripción, categoría, proveedor, unidad, costo unitario, stock mínimo, fecha de vencimiento y foto.

### Movimientos
- **Compra:** suma stock y puede actualizar el costo unitario.
- **Merma:** acceso rápido “Registrar merma”, con causa (caducado, derrame, error de preparación…) y la pérdida económica calculada.
- **Traslado** entre sucursales (si el insumo no existe en el destino, se crea).
- **Ajuste** por conteo físico.
- **Kardex inmutable:** cada cambio de stock (incluidos + / −, ventas y ediciones) queda registrado por la base de datos con fecha y hora, usuario, cantidad, stock resultante, motivo y costo. Nadie puede editarlo ni borrarlo desde la app.

### Ventas y recetas
- **Escandallo:** cada producto del menú lista los insumos y cantidades que consume (ej. Latte = 18 g de café + 200 ml de leche + 1 vaso). Las unidades se convierten solas (g ↔ lb ↔ kg ↔ oz, ml ↔ L ↔ galones).
- Cada receta muestra su costo y cuántas se pueden preparar con el stock actual.
- **Registrar venta:** al confirmar el ticket se descuentan automáticamente los insumos. Si falta stock, la venta se registra igual, el insumo queda en 0 y aparece un aviso.
- Las recetas usan el código del insumo, así una misma receta sirve en todas las sucursales.

### Compras y reportes
- **Lista de compras sugerida:** insumos con stock bajo o agotados, agrupados por proveedor, con la cantidad sugerida (para llegar a 2 × el mínimo, configurable) y el costo estimado. La cantidad se puede editar, y “Copiar pedido” deja el texto listo para WhatsApp o correo.
- **Exportar** a Excel (.xlsx), CSV y PDF: inventario general, lista de compras e historial de movimientos.
