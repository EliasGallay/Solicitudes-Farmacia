// Acciones que escriben las RPCs y triggers de supabase/migrations/202610020001_request_management.sql
// y, para Movilidad, de 202610280001_fleet.sql.
export const auditActions = [
  'request.created', 'request.cancelled', 'request.purchase_requirement', 'delivery.registered', 'delivery.voided', 'items.closed', 'closure.voided', 'request.edited', 'delivery.received', 'delivery.signed_note', 'receipt.resolved', 'request.comment',
  'vehicle.created', 'vehicle.updated', 'vehicle.deactivated', 'vehicle.activated', 'vehicle_record.created', 'vehicle_record.voided',
  'vehicle_request.created', 'vehicle_request.purchase_requirement', 'vehicle_request.completed', 'vehicle_request.cancelled',
  'fleet_evidence.added', 'fleet_evidence.deleted',
  'free_request_created', 'free_request_closed', 'free_request_delivery_registered', 'free_delivery_confirmed', 'free_delivery_voided', 'free_signed_note_added', 'free_request_purchase_requirement', 'free_lines_closed', 'free_request_cancelled',
  'staff_member.create', 'staff_member.update', 'staff_member.deactivate', 'staff_member.reactivate',
  'staff_leave.register', 'staff_leave.update', 'staff_leave.void',
  'staff_incident.register', 'staff_incident.update', 'staff_incident.void', 'staff_incident.event', 'staff_incident_event.void',
] as const
export type AuditAction = (typeof auditActions)[number]

export const auditActionLabels: Record<AuditAction, string> = {
  'request.created': 'Solicitud creada',
  'request.cancelled': 'Solicitud cancelada',
  'request.purchase_requirement': 'Requerimiento de compra',
  'delivery.registered': 'Entrega registrada',
  'delivery.voided': 'Entrega anulada',
  'items.closed': 'Pendiente cerrado',
  'closure.voided': 'Cierre anulado',
  'request.edited': 'Solicitud corregida',
  'delivery.received': 'Recepción confirmada',
  'delivery.signed_note': 'Remito firmado adjuntado',
  'receipt.resolved': 'Diferencia de recepción resuelta',
  'request.comment': 'Comentario agregado',
  'vehicle.created': 'Vehículo creado',
  'vehicle.updated': 'Vehículo actualizado',
  'vehicle.deactivated': 'Vehículo desactivado',
  'vehicle.activated': 'Vehículo activado',
  'vehicle_record.created': 'Registro de vehículo cargado',
  'vehicle_record.voided': 'Registro de vehículo anulado',
  'vehicle_request.created': 'Solicitud de servicio creada',
  'vehicle_request.purchase_requirement': 'Requerimiento de compra (Movilidad)',
  'vehicle_request.completed': 'Solicitud de servicio completada',
  'vehicle_request.cancelled': 'Solicitud de servicio cancelada',
  'free_request_created': 'Compras generales: pedido creado',
  'free_request_closed': 'Compras generales: pedido cerrado',
  'free_request_purchase_requirement': 'Compras generales: requerimiento de compra',
  'free_lines_closed': 'Compras generales: productos cerrados',
  'free_request_cancelled': 'Compras generales: pedido cancelado',
  'free_request_delivery_registered': 'Compras generales: entrega registrada',
  'free_delivery_confirmed': 'Compras generales: recepción confirmada',
  'free_delivery_voided': 'Compras generales: entrega anulada',
  'free_signed_note_added': 'Compras generales: remito firmado adjuntado',
  'staff_member.create': 'Alta de persona',
  'staff_member.update': 'Edición de ficha',
  'staff_member.deactivate': 'Baja de persona',
  'staff_member.reactivate': 'Reactivación de persona',
  'staff_leave.register': 'Alta de licencia',
  'staff_leave.update': 'Corrección de licencia',
  'staff_leave.void': 'Anulación de licencia',
  'staff_incident.register': 'Alta de novedad',
  'staff_incident.update': 'Corrección de novedad',
  'staff_incident.void': 'Anulación de novedad',
  'staff_incident.event': 'Seguimiento de novedad',
  'staff_incident_event.void': 'Anulación de seguimiento',
  'fleet_evidence.added': 'Archivo adjuntado (Movilidad)',
  'fleet_evidence.deleted': 'Archivo borrado (Movilidad)',
}

// Etiqueta de una acción; las desconocidas (futuras) se muestran tal cual.
export function auditActionLabel(action: string) {
  return Object.hasOwn(auditActionLabels, action) ? auditActionLabels[action as AuditAction] : action
}

// Enlace a la entidad afectada, si tiene pantalla propia.
export function auditEntityHref(entityType: string, entityId: string) {
  if (entityType === 'request') return `/solicitudes/${entityId}`
  if (entityType === 'delivery') return `/entregas/${entityId}`
  if (entityType === 'free_request') return `/solicitudes/${entityId}`
  // Entrega de compras generales: su remito imprimible (mismo lugar que las entregas de catálogo).
  if (entityType === 'free_request_delivery') return `/remitos/${entityId}`
  if (entityType === 'vehicle') return `/movilidad/vehiculos/${entityId}`
  if (entityType === 'vehicle_request') return `/movilidad/solicitudes/${entityId}`
  return null
}

// Cambios de un registro de auditoría para leer en pantalla: solo los campos que cambiaron, con su valor
// antes y después. Un alta no tiene "antes" y una anulación no tiene "después": se muestran como "—".
export type AuditChange = { field: string; label: string; from: string; to: string }

const HIDDEN_FIELDS = new Set(['id', 'created_at', 'updated_at'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Nombres en español de los campos que aparecen en la auditoría (personal, licencias, novedades, vehículos).
const auditFieldNames: Record<string, string> = {
  first_name: 'Nombre', last_name: 'Apellido', dni: 'DNI', birth_date: 'Fecha de nacimiento', hire_date: 'Fecha de ingreso',
  profession: 'Profesión', matricula: 'Matrícula', phone: 'Teléfono', email: 'Email', address: 'Domicilio', comment: 'Comentario',
  active: 'Activo', kind: 'Tipo', starts_on: 'Desde', ends_on: 'Hasta', days: 'Días', hours: 'Horas', note: 'Nota',
  category: 'Categoría', occurred_on: 'Fecha del hecho', event_on: 'Fecha del seguimiento', description: 'Descripción',
  void_reason: 'Motivo de anulación', name: 'Nombre', plate: 'Dominio', brand: 'Marca', model: 'Modelo', year: 'Año',
  internal_code: 'Código interno', status: 'Estado', lines: 'Líneas',
}

export function auditFieldLabel(field: string) {
  if (Object.hasOwn(auditFieldNames, field)) return auditFieldNames[field]
  const text = field.replace(/_/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// Valores que son códigos internos: se muestran con su nombre.
const auditValueNames: Record<string, string> = { vacation: 'Vacaciones', hours_permit: 'Permiso por horas', other: 'Otro' }

function formatAuditValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'Sí' : 'No'
  if (typeof value === 'string') {
    if (Object.hasOwn(auditValueNames, value)) return auditValueNames[value]
    // Fechas (también timestamps): dd/mm/aaaa.
    const date = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
    if (date) return `${date[3]}/${date[2]}/${date[1]}`
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

export function auditChanges(before: unknown, after: unknown): AuditChange[] {
  const previous = isRecord(before) ? before : {}
  const next = isRecord(after) ? after : {}
  const fields = [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter((field) => !HIDDEN_FIELDS.has(field) && !field.endsWith('_id'))
  return fields.flatMap((field) => {
    const from = formatAuditValue(previous[field])
    const to = formatAuditValue(next[field])
    return from === to ? [] : [{ field, label: auditFieldLabel(field), from, to }]
  })
}
