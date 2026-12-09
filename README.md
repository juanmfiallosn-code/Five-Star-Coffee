# Five Star Coffee · Inventario de insumos

Sistema web interno para el personal y encargados: controla el stock de insumos de la cafetería (café en grano, chocolate, leche, jarabes, desechables…) por sucursal o bodega. Está pensado para usarse desde el celular y requiere iniciar sesión.

Es un sitio estático (HTML + CSS + JavaScript con módulos ES), sin paso de compilación. Usa Supabase para la autenticación, la base de datos, las fotos y la sincronización en tiempo real.

## Estructura

```
index.html                 Vista única: login + inventario + modal de insumo
css/styles.css             Estilos (identidad visual de Five Star, mobile-first)
js/config.js               Lee las variables de entorno (window.__ENV__) y define las unidades
js/supabase-service.js     Capa de datos: auth, select/insert/update/delete, Storage, Realtime
js/app.js                  Lógica de la interfaz
assets/                    Logo e imagen por defecto de los insumos
supabase/schema.sql        Tablas, seguridad (RLS), función de stock, bucket de fotos
scripts/generate-env.sh    Genera env.js a partir de las variables de entorno
```

## Puesta en marcha

1. **Base de datos:** en Supabase, abre *SQL Editor*, pega `supabase/schema.sql` y ejecútalo. Crea las tablas `branches` y `supplies`, las políticas de seguridad, la función `adjust_supply_quantity`, el bucket público `insumos` y una sucursal inicial.
2. **Usuarios del personal:** en *Authentication → Users*, crea o invita a cada empleado. Recomendado: en *Authentication → Providers → Email*, desactiva los registros públicos (*Allow new users to sign up*) para que solo entren las cuentas que tú crees.
3. **Conexión a Supabase (`env.js`):** la URL del proyecto y la *anon key* están en `env.js`, que se publica junto con la página en GitHub Pages. Si cambias de proyecto de Supabase, edita ese archivo con los valores de *Project Settings → API*, o regenéralo desde variables de entorno con `./scripts/generate-env.sh` (lee `SUPABASE_URL` y `SUPABASE_ANON_KEY`, o un archivo `.env` basado en `.env.example`).

4. **Probar localmente** (los módulos ES necesitan un servidor, no basta con abrir el archivo):

   ```bash
   python3 -m http.server 8080
   ```

La *anon key* de Supabase está hecha para usarse en el navegador, por eso puede estar en `env.js` y en el repositorio. Lo que protege los datos son las políticas RLS: sin sesión iniciada no se puede leer ni modificar nada. **Nunca** pongas la *service_role key* en `env.js` ni en ningún archivo del sitio.

## Funciones

- Selector de sucursal o bodega, con stock independiente en cada una. Se pueden crear sucursales desde el mismo selector.
- Búsqueda por nombre, código o descripción, y filtro *Todos* / *Solo agotados*.
- Tarjetas con foto (o imagen por defecto), código, nombre, descripción y estado.
- Botones grandes − / + (pasos de 0.5 para lb, kg, galones y litros; de 1 para el resto). Tocar el número permite escribir una cantidad exacta con decimales (`12.5` o `12,5`).
- Interruptor *Agotado*: deja el stock en 0 y marca el insumo sin existencias. Al sumar stock se desmarca solo.
- Modal para añadir, editar o eliminar insumos, con subida de foto a Supabase Storage (se reduce a 800 px antes de subir).
- Los cambios de stock se aplican con una función atómica en el servidor y se sincronizan en tiempo real entre teléfonos.
