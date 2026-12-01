# Solicitudes de Insumos

Aplicación web para que los centros de salud de la Municipalidad de Funes pidan insumos a la Secretaría de Salud y para que la administración los entregue, haga el seguimiento y deje constancia de todo. Empezó como un sistema solo para farmacia y hoy cubre varios **rubros** de insumos (Farmacia, Limpieza, Laboratorio y Librería) y un módulo aparte de **Movilidad** para la flota de vehículos.

## Qué problema resuelve

Antes, los pedidos de los centros viajaban por mensajes, planillas y papel. Eso traía problemas:

- no se sabía qué se había pedido, qué se entregó y qué faltaba;
- las entregas parciales y los faltantes se perdían entre un pedido y otro;
- no había constancia de que el centro hubiera recibido lo enviado, ni de las diferencias (faltantes, productos dañados o equivocados);
- no quedaba registro de quién hizo cada cosa y cuándo.

La app ordena ese circuito en un solo lugar:

1. **El centro pide.** Un usuario del centro arma la solicitud con productos del catálogo de su rubro y agrega observaciones.
2. **La administración entrega.** Registra entregas totales o parciales, cada una con su número de remito imprimible. Si algo no se puede entregar, cierra el pendiente con un motivo (sin stock, discontinuado, etc.). Si hay que comprarlo, anota el número de requerimiento de compra.
3. **El centro confirma la recepción.** Confirma producto por producto: recibido conforme, con diferencia o producto equivocado. Si el centro no la confirma en el sistema, el admin puede hacerlo con la foto del remito firmado.
4. **La administración resuelve las diferencias.** El faltante vuelve a pendiente para reenviarlo, o se cierra.
5. **Todo queda registrado.** Historial por solicitud, auditoría global y notificaciones a los involucrados.

### Estados de una solicitud

El estado lo calcula la base de datos con las cantidades; nadie lo edita a mano (`src/lib/request-status.ts`).

| Estado | Significa |
|---|---|
| Pendiente | Hay productos sin entregar y todavía no hubo entregas. |
| En compras | Tiene requerimiento de compra registrado y queda pendiente. |
| Entrega parcial | Se entregó una parte y queda pendiente. |
| Entregada | Se entregó todo, pero falta que se confirme la recepción. |
| Recibida | Entregada y confirmada, sin diferencias abiertas. |
| Cerrada | Lo que faltaba se cerró (o el centro canceló la solicitud). |

## Roles

- **Administrador** (uno global, sin centro): ve todos los centros y rubros. Entrega, cierra, corrige solicitudes, registra requerimientos de compra, resuelve diferencias y confirma recepciones con el remito firmado. Administra catálogos, usuarios, centros y la flota de Movilidad. También ve la auditoría y un panel con métricas.
- **Solicitante** (pertenece a un centro y tiene uno o más rubros): crea solicitudes de sus rubros, sigue su estado, confirma lo que recibió, imprime la constancia de recepción y puede cancelar mientras no haya entregas. Si tiene el rubro **Movilidad**, ve ese módulo; si solo tiene Movilidad, ve únicamente ese módulo.
- **Compras** (sin centro ni rubros): ve, de todos los centros, las solicitudes con requerimiento de compra y su historial, y deja comentarios en él. No crea, entrega ni modifica solicitudes.

## Funcionalidades

- **Solicitudes:** asistente de nueva solicitud con catálogo por rubro; listado y detalle con filtros, búsqueda y paginación; acceso directo «Por confirmar»; hoja de pedido imprimible; cancelación por el centro.
- **Gestión del admin:** bandeja «Por atender» ordenada por antigüedad, con días de espera.
  - Entregas parciales o totales, incluso por encima de lo pedido.
  - Cierre del pendiente con motivo; anulación de entregas y de cierres hechos por error.
  - Corrección de cantidades y productos con motivo.
  - Requerimiento de compra.
- **Entregas y remitos:** sección Entregas con búsqueda por número de remito o de solicitud. Remito imprimible y constancia de recepción imprimible.
- **Recepción:** confirmación por línea (conforme, con diferencia, producto equivocado) y resolución de diferencias por el admin. Confirmación por el admin adjuntando el remito firmado (foto JPG/PNG/WebP o PDF, hasta 5 MB; las fotos se achican en el navegador).
- **Catálogos:** productos y tipos de producto por rubro, con activación y desactivación.
- **Centros:** alta, renombrado y desactivación de centros de salud y dependencias.
- **Movilidad (flota de vehículos):**
  - Vehículos con nombre, marca, modelo, año, dominio e identificador interno (por ejemplo «Blanco 01»).
  - Historial de mantenimientos y reparaciones: qué, cuándo y dónde.
  - Solicitudes de servicio con texto libre, que el admin pasa a compras y que se cierran cargando la reparación en el historial.
  - Archivos de evidencia (presupuestos, facturas, fotos y otra documentación clasificada por tipo) en las solicitudes y en cada registro del historial; JPG/PNG/WebP o PDF hasta 10 MB, con borrado lógico por quien lo subió o el admin.
- **Usuarios:** alta, edición, centro y rubros, contraseña temporal, desactivación y baja. La contraseña se cambia obligatoriamente al primer ingreso; también hay recuperación por email.
- **Notificaciones** en la app (campana y sección propia) generadas por cada operación, incluidas las de Movilidad.
- **Auditoría** con filtros por acción, usuario y fecha.
- **Búsquedas tolerantes:** ignoran acentos, mayúsculas y errores de tipeo («diasepam» encuentra «Diazepam»).
- **Recorridos guiados** por pantalla para el solicitante, modo claro y oscuro, diseño adaptable a celular.

## Cómo está construida

### Tecnologías

- **Next.js 16** (App Router, Server Components y Server Actions), **React 19** y **TypeScript**.
- **Supabase**: Postgres, Auth y Storage (buckets privados `remitos-firmados` y `movilidad-evidencias`). Las reglas de negocio viven en la base: RLS y funciones RPC.
- **Tailwind CSS 4** con tokens semánticos y componentes estilo shadcn/ui (Radix); íconos de `lucide-react`, tema con `next-themes`, recorridos con `driver.js`.
- **React Hook Form + Zod 4** para formularios y validación; **Vitest** para tests.
- Despliegue en **Vercel**, con un Vercel Cron diario (`vercel.json`) que mantiene activo el proyecto de Supabase.

### Decisiones de arquitectura

- **La autorización se controla dos veces.** En la app, cada página y server action llama a su guard (`requireSession`, `requireRole('admin')`, `requireArea`, `requireFleetAccess`, en `src/lib/session.ts`). En la base, con RLS y funciones `security definer` (`current_app_role()`, `current_health_center_id()`, `has_area()`). La base es la autoridad; la app solo responde antes y mejor.
- **Los rubros son datos, no código.** Viven en `public.areas`; cada uno es de insumos (`supplies`) o de flota (`fleet`). Los tipos de producto son por rubro. Movilidad usa sus propias tablas (`vehicles`, `vehicle_records`, `vehicle_requests`), no las de solicitudes.
- **Las escrituras de negocio son RPCs transaccionales.** Ejemplos: `create_request_with_items`, `register_delivery`, `close_request_items`, `void_delivery`, `confirm_receipt`, `confirm_receipt_with_signed_note`. Cada una bloquea la solicitud (`for update`), revalida saldos y permisos y escribe el evento de auditoría en la misma transacción. Dos operaciones sobre la misma solicitud no pueden pisarse.
- **Nada se borra.** Las entregas y los cierres se anulan; el pendiente se cierra con motivo; los remitos firmados quedan adjuntos; las evidencias de Movilidad tienen borrado lógico. El historial siempre se puede reconstruir.
- **Cantidades y estados calculados.** Las columnas generadas derivan lo entregado, lo pendiente y el estado de cada producto y de la solicitud. No hay un campo de estado editable que pueda quedar desactualizado.
- **Notificaciones desde la auditoría.** Un trigger sobre `audit_events` genera las notificaciones, así nacen en la misma transacción que la operación.
- **Mensajes por código.** Las acciones redirigen con `?error=<código>` / `?success=<código>`, y `src/lib/feedback.ts` los traduce al español. En la URL nunca viaja texto libre ni errores técnicos del backend.
- **Filtros y búsqueda en el servidor,** con el estado en la URL (`src/hooks/use-url-filters.ts`, `src/lib/filters.ts`). Se busca sobre columnas normalizadas con `unaccent` y variantes parecidas (`search_variants`).
- **Dos clientes de Supabase.** `src/lib/supabase/server.ts` usa la sesión del usuario y sirve para todos los datos. `src/lib/supabase/admin.ts` usa la clave secreta y se limita a la API de Auth en acciones de admin y a la tarea programada.

### Estructura del código

```
src/
  app/
    (app)/                 shell autenticado (sidebar): inicio, solicitudes, catálogo, movilidad, notificaciones, perfil
    (app)/(admin)/         solo admin: catalogos, usuarios, centros, entregas, auditoria
    remitos/, recepciones/, hojas-de-pedido/   documentos imprimibles, fuera del shell
    login/, change-password/, recuperar-contrasena/, auth/confirm/   acceso y contraseñas
    api/                   rutas de notificaciones y cron (/api/cron/keepalive)
    *-actions.ts           server actions (request-, request-management-, product-, user-, profile-, center-, fleet-, notification-)
  components/              componentes compartidos; ui/ (primitivas) y una carpeta por funcionalidad
  hooks/                   filtros y búsqueda en la URL
  lib/                     sesión, navegación, consultas, estados, filtros, mensajes, Movilidad, utilidades
  middleware.ts            refresca la sesión y redirige a /login
supabase/
  migrations/              esquema, RLS y RPCs (las aplica el workflow de CI, en orden)
  seed.sql, seed/          datos ficticios, catálogo real de farmacia y rubros
  checks/                  verificaciones SQL autocontenidas (no dejan datos)
  config.toml              Supabase local (CLI)
docs/
  ui-reference/            UI-SPEC.md (pantallas y comportamiento), DESIGN-SYSTEM.md, capturas
  plans/                   planes y diseños por fase, con decisiones registradas
tests/                     tests de Vitest
```

## Puesta en marcha local

Requisitos: Node.js 22 LTS y npm, y un proyecto de Supabase **de desarrollo** (remoto o local).

```powershell
npm install
copy .env.example .env.local   # completar las variables
npm run dev                    # http://localhost:3000
```

Variables (`.env.example`):

- `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: Supabase > Project Settings > API Keys.
- `SUPABASE_SECRET_KEY`: clave secreta, solo del servidor (gestión de usuarios). Nunca con prefijo `NEXT_PUBLIC_`.
- `CRON_SECRET`: secreto de Vercel Cron para `/api/cron/keepalive`. Solo hace falta en Vercel.

### Supabase local (opcional)

Con Docker instalado, `npx supabase start` levanta Supabase en la máquina (API en `http://127.0.0.1:54321`, Studio en `http://127.0.0.1:54323`) y aplica las migraciones y `supabase/seed.sql`. `npx supabase status` muestra las claves para `.env.local`. Los catálogos reales (`supabase/seed/productos.sql` y `supabase/seed/rubros.sql`) se cargan aparte.

Comprobaciones:

```powershell
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm test            # vitest
npm run build
```

## Base de datos (Supabase) — NO ejecutar sin autorización

Las migraciones las aplica solo el workflow `.github/workflows/migrations.yml` en cada push a `develop` (preview) y a `main` (producción). No pide confirmación en Actions: revisá el PR antes de mergear. La lista de abajo es el historial en orden, para reconstruir un proyecto desde cero o revisar qué se aplicó.

1. Aplicar `supabase/migrations/202609180001_initial_schema.sql`. Esquema inicial (centros, perfiles, productos, solicitudes, entregas).
2. Ejecutar `supabase/seed.sql` únicamente en el proyecto vacío. Contiene 3 centros (Houssay, Maradona, Faust) y 5 productos ficticios.
3. Aplicar `supabase/migrations/202609210001_access_policies.sql`. Políticas RLS iniciales y la RPC para crear solicitudes.
4. Aplicar `supabase/migrations/202609240001_request_item_quantities.sql`. Columnas computadas `delivered_quantity` y `pending_quantity` en `request_items`.
5. Aplicar `supabase/migrations/202609240002_request_status.sql`. Estado calculado `request_status` en `requests` e `item_status` en `request_items`.
6. Aplicar `supabase/migrations/202609240003_request_number.sql`. Número de solicitud (`request_number`, secuencia global).
7. Aplicar `supabase/migrations/202609240004_request_observations.sql`. Observaciones de la solicitud (`create_request_with_items` acepta la observación como parámetro opcional).
8. Aplicar `supabase/migrations/202609240005_product_type.sql`. Tipo de producto; los existentes quedan como Descartable y se corrigen desde `/catalogos`.
9. Aplicar `supabase/migrations/202609240006_search.sql`. `unaccent` y columnas de búsqueda normalizada que usan todos los buscadores.
10. Ejecutar `supabase/seed/productos.sql`. Catálogo real de farmacia (72 productos por unidad; correcciones en `supabase/seed/productos-borrador.csv`). Desactiva los productos ficticios.
11. Aplicar `supabase/migrations/202609280001_areas.sql`. Rubros (`areas`, `profile_areas`, tipos de producto por rubro); todo lo existente queda en Farmacia y el rol `pharmacist` pasa a `requester`.
12. Aplicar `supabase/migrations/202609280002_area_policies.sql`. Acceso por rubro: el admin ve todos; el solicitante, solo los suyos y su centro.
13. Aplicar `supabase/migrations/202609300001_user_admin.sql`. Gestión de usuarios desde `/usuarios`.
14. Aplicar `supabase/migrations/202610010001_own_profile.sql`. El propio usuario edita su nombre desde `/perfil`.
15. Aplicar `supabase/migrations/202610020001_request_management.sql`. Entregas con número de remito, cierres con motivo, anulación, cancelación por el solicitante y auditoría.
16. Aplicar `supabase/migrations/202610030001_request_actor_names.sql`. Nombres de quienes actuaron sobre la solicitud, para el historial.
17. Aplicar `supabase/migrations/202610040001_delivery_receipts.sql`. Confirmación de recepción por el centro, diferencias y su resolución; estado «Recibida».
18. Aplicar `supabase/migrations/202610080001_notifications.sql`. Notificaciones dentro de la app, generadas desde la auditoría.
19. Aplicar `supabase/migrations/202610190001_wrong_product_receipts.sql`. Opción «Producto equivocado» al confirmar la recepción.
20. Aplicar `supabase/migrations/202610190002_keepalive.sql`. Actividad diaria para que el proyecto gratuito no se pause (la llama `/api/cron/keepalive`). Aplicarla en cada proyecto que se quiera mantener activo.
21. Aplicar `supabase/migrations/202610200001_admin_metrics.sql`. Métricas del panel del administrador.
22. Aplicar `supabase/migrations/202610210001_purchase_requirements.sql`. Requerimiento de compra y estado «En compras».
23. Aplicar `supabase/migrations/202610210002_purchase_requirement_actor.sql`. Nombre de quien registró el requerimiento en el historial.
24. Aplicar `supabase/migrations/202610210003_void_closures.sql`. Anulación de cierres hechos por error.
25. Aplicar `supabase/migrations/202610210004_over_delivery.sql`. Entregas por encima de lo pendiente; el pendiente nunca queda negativo.
26. Aplicar `supabase/migrations/202610220001_fuzzy_search.sql`. Búsquedas tolerantes a errores de tipeo (`fuzzystrmatch`, `search_variants`).
27. Aplicar `supabase/migrations/202610230001_request_edits.sql`. Corrección de solicitudes por el admin, con motivo e historial.
28. Aplicar `supabase/migrations/202610230002_signed_delivery_notes.sql`. Confirmación de recepción por el admin con el remito firmado: bucket privado `remitos-firmados` (JPG, PNG, WebP o PDF, hasta 5 MB), tabla `delivery_signed_notes` y RPC `confirm_receipt_with_signed_note`.
29. Aplicar `supabase/migrations/202610270001_health_center_admin.sql`. Alta, renombrado y desactivación de centros por el admin (sección Centros); nombres únicos sin distinguir mayúsculas, hasta 80 caracteres.
30. **Antes de desplegar el código que incluye Movilidad** (la sesión consulta `areas.kind` y las notificaciones `vehicle_request_id`: sin estas dos migraciones todos los usuarios quedan sin rol), aplicar `supabase/migrations/202610280001_fleet.sql`. Módulo Movilidad: rubro `fleet` («Movilidad»), vehículos, historial de mantenimientos y reparaciones, y solicitudes de servicio con requerimiento de compra.
31. Aplicar `supabase/migrations/202610280002_fleet_notifications.sql`. Notificaciones de las solicitudes de servicio de Movilidad (`notifications.vehicle_request_id`). Después correr `supabase/checks/movilidad.sql` en el SQL Editor: todas las filas tienen que empezar con «ok» (no deja datos).
32. Aplicar `supabase/migrations/202610290001_fleet_evidence.sql`. Archivos de evidencia de Movilidad: bucket privado `movilidad-evidencias` (JPG, PNG, WebP o PDF, hasta 10 MB), tipos de documento (`evidence_document_types`) y archivos con borrado lógico (`fleet_evidence`). Volver a correr `supabase/checks/movilidad.sql`.
33. Ejecutar `supabase/seed/rubros.sql`. Carga Librería, Laboratorio y Limpieza con sus productos; es idempotente.
34. Aplicar `supabase/migrations/202611110001_purchasing_role.sql` **sola** (agrega el rol `purchasing` al enum; Postgres no deja usarlo en la misma ejecución).
35. Aplicar `supabase/migrations/202611110002_purchasing_access.sql`. Rol Compras: lee solo las solicitudes con requerimiento de compra, de todos los centros y rubros; comentarios de texto libre en el historial (`request_comments`, `add_request_comment`) que escriben el admin y Compras y ven todos los que ven la solicitud. Después correr `supabase/checks/compras.sql`: todas las filas tienen que empezar con «ok» (no deja datos).

36. Aplicar `supabase/migrations/202611180001_merge_requests.sql`. Unificar solicitudes: el admin pasa lo pendiente de una solicitud sin entregas a otra abierta del mismo centro y rubro (`merge_requests`); la de origen queda cerrada con motivo «Duplicado» y lo sumado queda en el historial de la destino.
37. Aplicar `supabase/migrations/202611180002_unified_requests.sql` **después** del punto 36. Estado «Unificada» para la origen (`request_status`) y registro de unificaciones (`request_merges`): la origen muestra con qué solicitud se unificó y la destino lista de cuáles recibió lo pendiente.

38. Aplicar `supabase/migrations/202611250001_ci_prueba_tabla_temporal.sql`. Prueba del workflow: crea y borra una tabla, sin efecto neto. No borrar el archivo: preview y producción ya lo registraron en su historial.

Si falta una migración, las pantallas que dependen de ella muestran un error de carga.

Gestión de personal (solo admin, `/personal`):

1. Aplicar `supabase/migrations/202611260001_staff.sql` (personal, CAPS y licencias) y correr `supabase/checks/personal.sql`.
2. Aplicar `supabase/migrations/202611270001_staff_incidents.sql` **después** del punto 1 (novedades de personal). Vuelve a correr `supabase/checks/personal.sql`: todas las filas tienen que empezar con «ok».
3. Aplicar `supabase/migrations/202611280001_staff_edit.sql` **después** del punto 2 (corrección de licencias y novedades).
4. Aplicar `supabase/migrations/202611280002_staff_incident_event_void.sql` **después** del punto 3 (anulación de seguimientos).

Pedidos libres y rol Coordinador de centro (`/pedidos-libres`, diseño en `docs/plans/diseno-pedido-libre-coordinador.md`). Aplicar en este orden, cada una en su propia ejecución:

1. `supabase/migrations/202611300001_coordinator_role.sql` (valor `coordinator` del enum; va sola).
2. `supabase/migrations/202611300002_free_requests.sql` (tablas, estado calculado y RLS).
3. `supabase/migrations/202611300003_free_request_rpcs.sql` (RPC de creación, entrega, confirmación, anulación, cierre y observaciones).
4. `supabase/migrations/202611300004_coordinator_access.sql` (perfil, alta de usuarios y pedidos normales del coordinador).
5. `supabase/migrations/202611300005_coordinator_receipts.sql` (el coordinador confirma recepciones y cancela pedidos normales de su centro).
6. `supabase/migrations/202611300006_free_signed_notes.sql` (remitos firmados de pedidos libres y nombres para la trazabilidad).
7. `supabase/migrations/202611300007_solicitudes_unificadas.sql` (número compartido con las solicitudes y vista `solicitudes_unificadas`, que usan Solicitudes, el panel de inicio y el menú).
8. `supabase/migrations/202611300008_compras_generales_rubro.sql` (rubro «Compras generales», con `kind = free`; lo ven el coordinador, compras y el admin).
9. `supabase/migrations/202611300009_free_delivery_numbers.sql` (remito `REM-n` de las entregas de compras generales, de la misma secuencia que las de catálogo).
10. `supabase/migrations/202611300010_free_request_notifications.sql` (notificaciones de compras generales, y de los coordinadores también para pedidos normales).
11. `supabase/migrations/202612010001_free_purchase_requirements.sql` (requerimiento de compra en pedidos libres: estado «En compras», búsqueda por requerimiento y acceso de Compras solo a los que lo tienen).
12. `supabase/migrations/202612010002_free_line_close_and_cancel.sql` (cierre de productos de a uno, cancelación del pedido sin entregas y trigger que bloquea entregas sobre productos cerrados).
13. `supabase/migrations/202612010003_free_receipt_resolution_and_closure_void.sql` (resolver diferencias de recepción —volver a pendiente o cerrar faltante—, anular cierres de producto y trazabilidad de quién resolvió o anuló).

Correr `supabase/checks/pedido-libre.sql` en una base local después del punto 10: cada fila tiene que empezar con «ok». El check cubre solo las reglas de pedido libre (puntos 1 a 4); las migraciones 7 a 10 se verificaron con consultas puntuales.

### Primer administrador

La cuenta inicial se crea a mano. Las demás se crean desde `/usuarios`.

1. Crear el usuario en Supabase > **Authentication > Users**. La contraseña no se guarda en el repositorio.
2. Asociarlo a un perfil de administrador:

```sql
insert into public.profiles (user_id, full_name, role, health_center_id, must_change_password)
select id, 'Administrador inicial', 'admin', null, true
from auth.users
where email = 'admin@ejemplo.com';
```

En el primer ingreso se pide cambiar la contraseña. Desde ahí, el admin crea los centros en `/centros` y los solicitantes, con su centro y sus rubros, en `/usuarios`.

### Habilitar Movilidad

1. Aplicar `202610280001_fleet.sql` y `202610280002_fleet_notifications.sql` **antes de desplegar el código**, después `202610290001_fleet_evidence.sql`, y correr `supabase/checks/movilidad.sql`.
2. Crear la dependencia «Movilidad» en `/centros`.
3. En `/usuarios`, asignar a sus usuarios ese centro y el rubro **Movilidad**. Un usuario que solo tiene Movilidad ve únicamente ese módulo; uno que además tiene rubros de insumos ve los dos.
4. Cargar los vehículos desde `/movilidad` (solo el admin).

## Demo y entornos

### Demo (preview)

La rama `develop` se despliega en Vercel con esta URL, que no cambia entre deploys:

**https://solicitudes-farmacia-git-develop-coming1.vercel.app**

Usuarios de prueba (datos ficticios). La contraseña es la misma para todos: `Password123!`

| Usuario | Rol | Qué ve |
|---|---|---|
| `admin@prueba.test` | Administrador | Todo el sistema |
| `compras@prueba.test` | Compras | Solicitudes con requerimiento de compra |
| `centro.houssay@prueba.test` | Solicitante | Centro Houssay: Farmacia y Limpieza |
| `centro.maradona@prueba.test` | Solicitante | Centro Maradona: Farmacia y Laboratorio |
| `centro.faust@prueba.test` | Solicitante | Centro Faust: Librería |
| `movilidad@prueba.test` | Solicitante | Centro Houssay: solo Movilidad |

Los datos se cargan una vez por el workflow de `develop`. Si alguien cambia una contraseña, el workflow no la restablece.

### Integración continua

- `.github/workflows/ci.yml`: en cada PR y en cada push a `develop` o `main` corre lint, typecheck, tests y build.
- `.github/workflows/migrations.yml`: en cada push a `develop` o `main` hace un dry-run y aplica las migraciones pendientes. En `develop` además crea los usuarios de prueba y carga `supabase/seed/datos-prueba-develop.sql`. Producción nunca recibe la seed.
- `develop` y `main` exigen PR y el check `calidad` en verde.
- Cada PR se describe con la plantilla `.github/pull_request_template.md`.

### Environments de GitHub

Se configuran en Settings > Environments.

| Environment | Rama | Secrets | Variables |
|---|---|---|---|
| `preview` | `develop` | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_SECRET_KEY`, `SEED_PASSWORD` | `SUPABASE_PROJECT_REF` |
| `production` | `main` | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD` | `SUPABASE_PROJECT_REF` |

`SEED_PASSWORD` es la contraseña de los usuarios de prueba. Solo existe en `preview`.

La primera vez que se usó el workflow en producción, el historial de migraciones se registró a mano con `supabase migration repair --status applied`, porque las migraciones anteriores se habían aplicado sin la CLI.

## Convenciones

- Textos de la interfaz, comentarios, documentación y commits en español rioplatense.
- Colores solo con los tokens semánticos de `src/app/globals.css`; no se usan colores directos de Tailwind en las páginas.
- Antes de crear un componente, se revisa si ya existe (`docs/ui-reference/DESIGN-SYSTEM.md`).
- Validación con Zod en el cliente y en las server actions; los límites de longitud coinciden con los checks de la base.
- El trabajo se organiza en planes por fase (`docs/plans/`), donde se marcan los ítems hechos y se anota la decisión tomada.
