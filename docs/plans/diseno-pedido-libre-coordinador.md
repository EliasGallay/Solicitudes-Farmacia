# Diseño: pedido libre y rol coordinador de centro de salud

Estado: aprobado (2026-11-30). Implementado en la rama `feat/pedido-libre-coordinador` (desde origin/develop), sin commits y sin aplicar las migraciones en ninguna base todavía.

## Problema

Un coordinador de centro de salud necesita pedir cosas muy variadas (por ejemplo, materiales de
plomería para una base de tanque) que no conviene normalizar como los productos de farmacia. Hoy
cada ítem de `requests` apunta obligatoriamente a un producto del catálogo
(`request_items.product_id` es `not null`).

## Decisiones tomadas

- **Pedido libre separado** (2026-11-27): tablas propias. **No se flexibiliza ninguna tabla ni RPC
  existente** (`requests`, `request_items`, `deliveries`, `delivery_items`, `delivery_item_receipts`,
  `delivery_signed_notes`, `request_observations`).
- **Reutilizar lo genérico** (código y patrón, no tablas): labels y badges de estado
  (`src/lib/request-status.ts`), vistas de filtro (`statusViews`), componente de línea de tiempo de
  trazabilidad, feedback y mapeo de errores, criterio de auditoría (`audit_events`), patrón de RLS y
  de RPCs `security definer`, y el mecanismo de remitos firmados (mismo bucket y mismas reglas).
- **Compras ve los pedidos libres** (2026-11-27): lectura de todos los centros, y puede dejar
  observaciones, igual que en pedidos normales. No entrega, no cierra, no confirma.
- **Cantidad opcional por línea:** si la línea tiene cantidad, las entregas se hacen por cantidad
  (con pendiente calculado, como en pedidos normales). Si no tiene, la línea se entrega completa.

## Alcance

- Rol nuevo `coordinator`, ligado a un centro de salud, igual que `requester`.
- El coordinador hace sus pedidos normales de los rubros habilitados (sin cambios) **y** pedidos
  libres (nuevo, en su propia página).
- Visibilidad: coordinador ve los de su centro; admin y compras ven todos.
- Fuera de alcance v1: precios, aprobaciones por etapas, notificaciones, anulación de entregas
  (igual que en pedidos normales, se anula con motivo cuando el flujo lo tenga; ver tareas).

## Rol `coordinator`

- Nuevo valor del enum `app_role`: `alter type public.app_role add value 'coordinator'`. Va en su
  propia migración y sentencia (Postgres no deja usar un valor nuevo en la misma transacción).
- Se asigna desde `/usuarios`, igual que `requester`.
- `current_app_role()` ya lo devuelve. Las RLS de pedidos normales no cambian.
- Guard en la app: `requireRole('coordinator')` para crear, y `requireRole(['coordinator', 'admin', 'purchasing'])`
  para leer, según la página. La base repite la regla en cada RPC.

## Modelo de datos (tablas nuevas)

**`free_requests`** (cabecera)
- `id uuid` pk; `health_center_id uuid` not null (FK `health_centers`);
- `comment text` opcional, 1 a 500 caracteres, sin espacios en los bordes;
- `created_at`, `created_by` (FK `profiles`).

**`free_request_lines`** (ítems de texto libre)
- `id uuid` pk; `free_request_id` not null (FK, `on delete restrict`); `position integer` not null;
- `description text` not null, 1 a 300 caracteres, sin espacios en los bordes;
- `requested_quantity numeric(10,2)` opcional, `> 0`; si es null, la línea es un ítem completo.

**`free_request_deliveries`** y **`free_request_delivery_lines`** (entregas, como `deliveries` y
`delivery_items` pero propias)
- Entrega: `id`, `free_request_id`, `delivered_at`, `delivered_by`, `comment` opcional.
- Línea de entrega: `delivery_id`, `free_request_line_id`, `delivered_quantity numeric(10,2)` > 0
  (si la línea no tiene cantidad, es 1 y no se puede entregar dos veces).
- No se borran; anulación con motivo, como en `deliveries`.

**`free_request_line_receipts`** (confirmación del centro, como `delivery_item_receipts`)
- Por línea entregada: `received_quantity` (o confirmación simple si no hay cantidad), diferencia
  con motivo si no coincide. Pasa a la cabecera como `received` cuando todas las líneas están
  confirmadas sin diferencias abiertas.

**`free_request_observations`** (como `request_observations`): texto de seguimiento, de admin,
compras o coordinador del centro. Solo se agrega.

**`free_request_signed_notes`** (como `delivery_signed_notes`): remito firmado adjunto a una
entrega; bucket privado existente, mismas reglas de tamaño y tipo de archivo.

Nada se borra. Las cancelaciones y cierres van con motivo.

## Estados: mismo ciclo que pedidos normales

Calculados (no se guardan), con los labels de `request-status.ts`:

- `pending` Pendiente: ninguna entrega.
- `partial` Entrega parcial: entregas parciales, con pendiente.
- `completed` Entregada: todo entregado, falta la confirmación del centro.
- `received` Recibida: confirmado sin diferencias abiertas.
- `closed` Cerrada: el admin cierra; las líneas pendientes quedan cerradas con motivo.

La regla de cálculo se escribe en una función `free_request_status(id)`, copiada del patrón de
`request_status` pero sobre las tablas nuevas.

## RPCs (security definer, con auditoría)

- `create_free_request(p_comment, p_lines jsonb)`: solo coordinator; toma el centro del perfil;
  valida líneas (1 a 50) y cantidades; escribe `audit_events`.
- `register_free_delivery(p_free_request_id, p_lines jsonb, p_comment)`: solo admin; valida que no
  supere lo pendiente; escribe `audit_events`.
- `confirm_free_delivery(p_delivery_id, p_lines jsonb)`: solo coordinator del centro; confirma o
  registra diferencia con motivo.
- `void_free_delivery(p_id, p_reason)`: solo admin, motivo obligatorio.
- `close_free_request(p_id, p_reason)`: solo admin, motivo obligatorio; cierra pendientes.
- `add_free_request_observation(p_id, p_text)`: admin, compras o coordinator del centro.
- `free_request_actor_names(p_id)`: mismo criterio que `request_actor_names`, para la trazabilidad.

Errores `free_request_*` traducidos en `request-management.ts` y `feedback.ts`.

## UI

- Coordinador: página `/pedidos-libres` con formulario (una línea por ítem; cantidad opcional al
  final de la línea, por ejemplo `2 x unión doble de 32`), lista de pedidos con badge de estado,
  confirmación de recepción.
- Admin y compras: lista de todos los centros con filtros por centro y vista de estado; detalle con
  línea de tiempo (componente de trazabilidad reutilizado), observaciones y remitos. Admin entrega y
  cierra; compras solo lee y comenta.
- Textos en español rioplatense, siguiendo `docs/ui-reference/UI-SPEC.md`.

## Verificación

- `supabase/checks/pedido-libre.sql` (autocontenido, con rollback): creación por coordinator de su
  centro; rechazo en otro centro y para roles no permitidos; límites de líneas y largo; entrega que
  supera pendiente; estados Pendiente → Entrega parcial → Entregada → Recibida → Cerrada; confirmación
  con diferencia y motivo; RLS (coordinator no lee otro centro; compras lee todos y no escribe
  entregas).
- Tests unitarios (vitest) para validación pura (`src/lib/free-requests.ts`) y cálculo de estado.

## Tareas

- [x] T1: migración del enum `coordinator` (sentencia aparte). `202611300001_coordinator_role.sql`.
- [x] T2: tablas, función de estado, RLS y permisos. `202611300002_free_requests.sql`. Check en `supabase/checks/pedido-libre.sql`.
- [x] T3: RPCs de creación, entrega, confirmación, anulación, cierre y observaciones. `202611300003_free_request_rpcs.sql`. Pendiente: correr el check (sin base local en esta sesión).
- [x] T4: validación pura y tests unitarios. `src/lib/free-requests.ts`, `tests/free-requests.test.ts`.
- [x] T5: página del coordinador (formulario, lista, confirmación). `src/app/(app)/pedidos-libres/`.
- [x] T6: vista admin y compras (lista con filtros de estado y centro, entregas, cierre, observaciones, trazabilidad con nombres vía `free_request_actor_names`).
- [x] T7: remitos firmados (reutiliza bucket y reglas). `202611300006_free_signed_notes.sql`.
- [x] T8: mensajes de feedback, mapeo de errores y README (orden de migraciones). 

## Riesgos a vigilar

- Duplicar reglas de entrega y confirmación: cada copia debe probarse igual que la original (el check
  SQL cubre ambas).
- Que compras vea más de lo que debe: la RLS de `free_requests` y sus hijas se prueba con un usuario
  compras real.

## Decisiones de implementación (2026-11-30)

- **Cierre a nivel de pedido**, no por línea: `close_free_request` cierra el pedido completo con un motivo (el doc hablaba de cerrar pendientes por línea; se simplificó para v1).
- **Diferencias**: se registran con motivo en la confirmación; la resolución (reenviar o cerrar el faltante) queda fuera de v1.
- **Coordinador y pedidos normales**: `202611300004_coordinator_access.sql` le da centro, rubros, alta de usuario e inserción de ítems. `202611300005_coordinator_receipts.sql` le permite confirmar recepciones y cancelar pedidos normales de su centro (decisión del usuario, 2026-11-30), con la misma regla de centro y rubro que el solicitante.
- **Remitos firmados de pedido libre**: solo el admin sube; lo ven admin, compras y el coordinador del centro. La política de borrado de archivos no registrados ahora considera las dos tablas.
- **Nombres en la trazabilidad**: `free_request_actor_names` devuelve solo nombres de quienes actuaron sobre un pedido visible para quien consulta.
