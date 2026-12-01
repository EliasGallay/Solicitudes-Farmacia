# Plan: modelo de pedido único (pedido libre dentro de `requests`)

Estado: propuesto (2026-12-01). Sin implementar. Sin commits hasta aprobación.

## Objetivo

Que un pedido libre sea una solicitud más: una fila de `requests` en el rubro `compras_generales`, con
líneas de texto libre. Hoy vive en tablas propias (`free_requests`, `free_request_*`) con RPC, UI y
reglas duplicadas. El objetivo es un solo flujo de entrega, recepción, cierre, cancelación, remito y
historial, sin perder ningún dato de producción.

## Premisas verificadas en el repo

- `request_items.product_id` es `not null` desde `202609180001_initial_schema.sql`. Lo referencian 21
  migraciones y 15 archivos de `src/`.
- El rubro `compras_generales` ya existe en `areas` con `kind = 'free'` (`202611300008_compras_generales_rubro.sql`).
- Los pedidos libres ya usan la misma secuencia de número que las solicitudes (`SOL-n`), así que
  migrarlos no requiere renumerar.
- Los remitos de pedido libre usan la misma secuencia `REM-n` que catálogo.

**Pendiente de confirmar**: que la base de producción coincide con las migraciones del repo. Se
verifica con un dump de solo lectura (fase 0).

## Modelo objetivo

| Concepto | Hoy (pedido libre) | Después (modelo único) |
|---|---|---|
| Cabecera | `free_requests` | `requests` (área `compras_generales`) |
| Línea | `free_request_lines` (texto, cantidad opcional) | `request_items` con `product_id` nulo y `description` |
| Entrega | `free_request_deliveries` / `_delivery_lines` | `deliveries` / `delivery_items` |
| Recepción | `free_request_line_receipts` | `delivery_item_receipts` |
| Remito firmado | `free_request_signed_notes` | `delivery_signed_notes` |
| Observaciones | `free_request_observations` | `request_comments` / historial |
| Cierre | `closed_at` + líneas cerradas | cierres de `request_items` (`apply_closures`) |
| Cancelación | `closed_at` con motivo `cancelada` | cancelación de catálogo (`cancel_request`) |

Regla de cantidades: una línea sin cantidad (ítem completo, entregado una sola vez) necesita una
representación explícita. Opciones a decidir en fase 2: cantidad 1 con `full_delivery = true`, o
`quantity` nula con regla propia.

## Decisiones abiertas

1. **Historial (decidido 2026-12-01)**: se migran los pedidos libres existentes a `requests` con mapeo de
   ids. Hay pedidos generales ya cargados en producción, así que ningún dato se descarta: las tablas viejas
   quedan como respaldo de solo lectura hasta la fase 6.
2. **Creación (fijado)**: la elección entre pedido de catálogo y «Compras generales» se mantiene en el
   primer paso del stepper. La opción libre crea una solicitud del rubro `compras_generales` con líneas de
   texto. El cambio no altera la tarjeta ni el paso del stepper.
3. **Acceso a producción**: quién hace el dump y quién aplica las migraciones. Por CLAUDE.md, las
   migraciones las aplica una persona a mano.

## Fases

### Fase 0: respaldo y línea base (sin cambios en la base)

- [ ] Dump completo de producción (solo lectura) y restauración de prueba en una copia local.
- [ ] Conteos por tabla y totales de cantidades por solicitud, guardados como referencia.
- [ ] Confirmar que el esquema de producción coincide con las migraciones del repo.
- [ ] Ventana acordada si hace falta congelar escrituras durante la migración de datos.

### Fase 1: decisiones

- [x] Decidir el historial: migrar (2026-12-01).
- [ ] Definir la representación de «ítem completo» (opciones de fase 2).
- [ ] Aprobar este plan.

### Fase 2: expansión aditiva (reversible)

- [ ] `request_items.product_id` pasa a nulo, con restricción `product_id is not null or description is not null`.
- [ ] Columna `description` en `request_items`.
- [ ] `request_search_text` incluye descripciones de líneas libres.
- [ ] Firmas de las RPC de catálogo sin cambios (CLAUDE.md lo exige).
- [ ] Suite de chequeos SQL de `supabase/checks/` antes y después, en la base local.

### Fase 3: migración de datos (una transacción por lote, con reconciliación)

- [ ] Tabla de mapeo `free_request_migration_map` (id viejo → id nuevo, por entidad).
- [ ] `free_requests` → `requests`, preservando `request_number` (insertar valor explícito en la
      columna identity con `overriding system value`).
- [ ] `free_request_lines` → `request_items` con `product_id` nulo.
- [ ] Entregas → `deliveries` / `delivery_items`, preservando `delivery_number` (misma técnica).
- [ ] Recepciones → `delivery_item_receipts`, incluidas resolución y motivos.
- [ ] Remitos firmados → `delivery_signed_notes` (mismo bucket, mismas rutas).
- [ ] Observaciones → comentarios del historial.
- [ ] Cierres por producto y cancelaciones → cierres de `request_items`, con motivo.
- [ ] Notificaciones y auditoría: referencias a ids nuevos vía el mapeo; el historial de auditoría no se reescribe.
- [ ] **Reconciliación obligatoria**: por cada pedido, el estado calculado, el pendiente, lo entregado y lo
      recibido de la versión nueva deben coincidir con la vieja. Cualquier diferencia frena la migración.

### Fase 4: cambio de lecturas

- [ ] Listado, detalle, constancia de recepción, remito y hoja de pedido leen de `requests`.
- [ ] Las rutas `/pedidos-libres` redirigen a su equivalente en `/solicitudes`.
- [ ] RLS: Compras ve solo pedidos con requerimiento; el coordinador, solo su centro. Comprobado con las
      filas migradas.

### Fase 5: cambio de escrituras

- [ ] **Creación**: la elección de pedido libre se mantiene en el primer paso del stepper. La opción
      «Compras generales» crea una solicitud del rubro `compras_generales` con líneas de texto libre.
      `create_request_with_items` se extiende para aceptar líneas libres, sin cambiar su firma (o un
      wrapper que la llame).
- [ ] Entregas, recepciones, cierres, cancelación y requerimiento usan las RPC de catálogo.
- [ ] Las RPC de pedido libre quedan deprecadas y sin uso en la UI.

### Fase 6: retiro

- [ ] Tablas viejas en solo lectura: revocar escrituras y dejar solo `select`, por un período acordado.
- [ ] Borrado de las tablas viejas: decisión aparte, con respaldo previo.

## Riesgos y controles

- **Producción**: nada se ejecuta contra producción desde el repo. Las migraciones las aplica una persona.
- **RPC de catálogo**: cambios aditivos, firmas estables, suite de chequeos antes de cada paso.
- **Semántica de cantidades**: definir la regla de ítem completo antes de migrar (decisión 1 de fase 1).
- **Números**: no se renumera nada. Las columnas identity se insertan con valor explícito.
- **Permisos**: la RLS de `requests` debe cubrir las filas migradas, incluido el acceso de Compras.
- **Trazabilidad**: auditoría y notificaciones se apuntan con el mapeo; el historial no se reescribe.
- **Rollback**: las tablas viejas no se tocan hasta el final de la fase 3. Si la reconciliación falla, se
      descarta la copia y se mantiene el flujo viejo.

## Criterios de aceptación

- Reconciliación sin diferencias en todos los pedidos migrados.
- Chequeos SQL de catálogo sin regresiones.
- Pedido nuevo de «Compras generales» recorre todo el ciclo: creación, requerimiento, entrega, recepción,
  diferencia, cierre de producto, anulación de cierre, remito, constancia y cancelación.
- Compras ve solo pedidos con requerimiento; el coordinador, solo los de su centro.

## Estimación y forma de trabajo

Trabajo grande: varias sesiones. Se hace en ramas chicas, una por fase, cada una con su reconciliación.
Cuando se apruebe, se convierte en documento de tareas de ODD (`odd/tasks/`).
