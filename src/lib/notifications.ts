import { formatVehicleRequestNumber } from './fleet'
import { formatDeliveryNumber, formatRequestNumber } from './requests'
import type { AppRole } from './session'
import type { createSupabaseServerClient } from './supabase/server'

type SupabaseClient = Awaited<ReturnType<typeof createSupabaseServerClient>>

// Tipos que genera el trigger notify_from_audit (supabase/migrations/202610080001_notifications.sql y,
// para Movilidad, 202610280002_fleet_notifications.sql).
export const notificationKinds = [
  'request.created', 'request.cancelled', 'delivery.registered', 'delivery.voided', 'items.closed', 'delivery.received', 'receipt.difference', 'receipt.resolved',
  'vehicle_request.created', 'vehicle_request.purchase_requirement', 'vehicle_request.completed', 'vehicle_request.cancelled',
  'free_request.created', 'free_request.closed', 'free_request.delivery_registered', 'free_request.delivery_voided', 'free_request.received', 'free_request.receipt_difference',
] as const
export type NotificationKind = (typeof notificationKinds)[number]

// Cada cuánto el shell vuelve a consultar las no leídas (además de al navegar y al volver a la pestaña).
export const NOTIFICATIONS_POLL_MS = 60_000

export type NotificationContext = {
  kind: string
  // Rol de quien la recibe: el admin ve de qué centro es la solicitud; el centro, que es de su centro.
  recipientRole: AppRole | null
  requestNumber: number | null
  deliveryNumber: number | null
  centerName: string | null
  areaName: string | null
  // Movilidad: vehículo de la solicitud de servicio (requestNumber es su número #SRV).
  vehicleName: string | null
}

// Título y detalle de una notificación. Toda operación sobre una solicitud se notifica al admin y al
// centro, así que cada texto tiene la versión de cada uno. Los datos de la solicitud pueden faltar
// si quien la recibe ya no la puede ver (por ejemplo, le quitaron el rubro): se muestra un texto genérico.
export function notificationText(context: NotificationContext): { title: string; body: string } {
  if (context.kind.startsWith('vehicle_request.')) return vehicleNotificationText(context)
  if (context.kind.startsWith('free_request.')) return freeRequestNotificationText(context)
  const admin = context.recipientRole === 'admin'
  const number = context.requestNumber != null ? formatRequestNumber(context.requestNumber) : null
  const area = context.areaName ? ` (${context.areaName})` : ''
  // "la solicitud #SOL-12 de CAPS Norte" para el admin; "la solicitud #SOL-12 de tu centro" para el centro.
  const owner = admin ? (context.centerName ? ` de ${context.centerName}` : '') : ' de tu centro'
  const request = number ? `la solicitud ${number}${owner}` : 'una solicitud'
  const delivery = context.deliveryNumber != null ? `la entrega ${formatDeliveryNumber(context.deliveryNumber)}` : 'una entrega'
  const center = context.centerName ?? 'El centro'

  switch (context.kind) {
    case 'request.created':
      return admin
        ? { title: 'Solicitud nueva', body: `${center} envió ${number ? `la solicitud ${number}` : 'una solicitud'}${area}.` }
        : { title: 'Solicitud nueva', body: `Se cargó ${request}${area}.` }
    case 'request.cancelled':
      return { title: 'Solicitud cancelada', body: `Se canceló ${request}${area}.` }
    case 'delivery.registered':
      return admin
        ? { title: 'Entrega registrada', body: `Se registró ${delivery} de ${request}.` }
        : { title: 'Entrega registrada', body: `Se registró ${delivery} de ${request}. Confirmá la recepción cuando llegue.` }
    case 'delivery.voided':
      return { title: 'Entrega anulada', body: `Se anuló ${delivery} de ${request}. Sus cantidades volvieron a quedar pendientes.` }
    case 'items.closed':
      return { title: 'Pendiente cerrado', body: `Se cerraron cantidades pendientes de ${request}: no se van a entregar.` }
    case 'delivery.received':
      return { title: 'Recepción confirmada', body: `Se confirmó la recepción de lo entregado en ${request}, sin diferencias.` }
    case 'receipt.difference':
      return admin
        ? { title: 'Diferencia en la recepción', body: `${center} informó diferencias en la recepción (faltantes o productos equivocados) de ${number ? `la solicitud ${number}` : 'una solicitud'}. Revisala para reenviar o cerrar lo no recibido.` }
        : { title: 'Diferencia en la recepción', body: `Se informaron diferencias en la recepción de ${request}. La administración la va a revisar.` }
    case 'receipt.resolved':
      return { title: 'Diferencia resuelta', body: `Se resolvió la diferencia de recepción de ${request}.` }
    default:
      return { title: 'Novedad', body: `Hay una novedad en ${request}.` }
  }
}

// Solicitudes de servicio de Movilidad: las ven el admin y los usuarios con el rubro, sin centro.
function vehicleNotificationText(context: NotificationContext) {
  const number = context.requestNumber != null ? formatVehicleRequestNumber(context.requestNumber) : null
  const request = number ? `la solicitud de servicio ${number}${context.vehicleName ? ` (${context.vehicleName})` : ''}` : 'una solicitud de servicio'
  switch (context.kind) {
    case 'vehicle_request.created':
      return { title: 'Solicitud de servicio nueva', body: `Se pidió ${request}.` }
    case 'vehicle_request.purchase_requirement':
      return { title: 'Solicitud de servicio en compras', body: `Se registró el requerimiento de compra de ${request}: quedó en compras.` }
    case 'vehicle_request.completed':
      return { title: 'Solicitud de servicio completada', body: `Se completó ${request}. El trabajo quedó en el historial del vehículo.` }
    case 'vehicle_request.cancelled':
      return { title: 'Solicitud de servicio cancelada', body: `Se canceló ${request}.` }
    default:
      return { title: 'Novedad', body: `Hay una novedad en ${request}.` }
  }
}

// Pantalla a la que lleva la notificación. La entrega registrada lleva directo a confirmar la recepción.
// `requestId`: la solicitud de insumos o, en Movilidad, la solicitud de servicio.
export function notificationHref(kind: string, requestId: string) {
  if (kind.startsWith('vehicle_request.')) return `/movilidad/solicitudes/${requestId}`
  if (kind === 'delivery.registered') return `/solicitudes/${requestId}/recibir`
  return `/solicitudes/${requestId}`
}

// Cuántas muestra el panel de la campana; el resto se ve en /notificaciones.
export const RECENT_NOTIFICATIONS_LIMIT = 8

const shortDateFormat = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: 'numeric', month: 'short' })

// Tiempo relativo para el panel: "Recién", "Hace 5 min", "Hace 3 h", "Ayer", "Hace 4 días" o la fecha.
export function formatRelativeTime(value: string, now: number = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - new Date(value).getTime()) / 60_000))
  if (minutes < 1) return 'Recién'
  if (minutes < 60) return `Hace ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Hace ${hours} h`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'Ayer'
  if (days < 7) return `Hace ${days} días`
  return shortDateFormat.format(new Date(value))
}

// Texto del contador del shell: más de 99 se muestra como "99+".
export function formatUnreadCount(count: number) {
  return count > 99 ? '99+' : String(count)
}

// No leídas de quien consulta (RLS limita a las propias). Ante un error, 0: el contador no bloquea el shell.
export async function countUnreadNotifications(supabase: SupabaseClient) {
  const { count, error } = await supabase.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null)
  return error ? 0 : (count ?? 0)
}

// Compras generales (pedido libre, supabase/migrations/202611300010_free_request_notifications.sql). Mismo tono
// que el resto; la solicitud se nombra igual, y el rubro es siempre Compras generales.
function freeRequestNotificationText(context: NotificationContext): { title: string; body: string } {
  const admin = context.recipientRole === 'admin'
  const number = context.requestNumber != null ? formatRequestNumber(context.requestNumber) : null
  const owner = admin ? (context.centerName ? ` de ${context.centerName}` : '') : ' de tu centro'
  const request = number ? `la solicitud ${number}${owner}` : 'una solicitud'
  const center = context.centerName ?? 'El centro'
  switch (context.kind) {
    case 'free_request.created':
      return admin
        ? { title: 'Compras generales nueva', body: `${center} pidió ${number ? `la solicitud ${number}` : 'una solicitud'} (Compras generales).` }
        : { title: 'Compras generales nueva', body: `Se cargó ${request} (Compras generales).` }
    case 'free_request.closed':
      return { title: 'Solicitud cerrada', body: `Se cerró ${request} (Compras generales). Lo pendiente no se va a entregar.` }
    case 'free_request.delivery_registered':
      return admin
        ? { title: 'Entrega registrada', body: `Se registró una entrega de ${request} (Compras generales).` }
        : { title: 'Entrega registrada', body: `Se registró una entrega de ${request} (Compras generales). Confirmá la recepción cuando llegue.` }
    case 'free_request.delivery_voided':
      return { title: 'Entrega anulada', body: `Se anuló una entrega de ${request} (Compras generales).` }
    case 'free_request.received':
      return { title: 'Recepción confirmada', body: `Se confirmó la recepción de ${request} (Compras generales), sin diferencias.` }
    case 'free_request.receipt_difference':
      return { title: 'Diferencia en la recepción', body: `Se informaron diferencias en la recepción de ${request} (Compras generales). La administración la va a revisar.` }
    default:
      return { title: 'Novedad', body: `Hay una novedad en ${request}.` }
  }
}
