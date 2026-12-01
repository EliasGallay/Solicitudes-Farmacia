'use server'

import { revalidatePath } from 'next/cache'
import { redirectAfterAction } from '@/lib/redirect'
import { z } from 'zod'
import { freeRequestErrorCode, freeRequestLinesSchema, freeRequestTextSchema } from '../lib/free-requests'
import { withFeedback, type FeedbackCode } from '../lib/feedback'
import { managementErrorCode, PURCHASE_REQUIREMENT_MAX_LENGTH } from '../lib/request-management'
import { isSignedNoteType, SIGNED_NOTE_MAX_BYTES, SIGNED_NOTES_BUCKET, signedNotePath } from '../lib/signed-notes'
import { requireRole, requireSession } from '../lib/session'

const uuidSchema = z.string().uuid()

// Las RPC de pedido libre validan lo mismo (supabase/migrations/202611300003_free_request_rpcs.sql).
// Un error de la base llega con un código corto como mensaje: se traduce a feedback sin mostrar el texto técnico.
function detailHref(id: string) {
  return `/solicitudes/${id}`
}

function fail(id: string | null, code: FeedbackCode): never {
  return redirectAfterAction(withFeedback(id ? detailHref(id) : '/solicitudes', 'error', code))
}

function text(formData: FormData, key: string) {
  const value = formData.get(key)
  return typeof value === 'string' ? value : ''
}

// Rutas a las que puede volver el formulario ante un error. Lista cerrada: nunca una URL libre del form.
const BACK_PATHS = ['/solicitudes/nueva?modo=libre'] as const

// Coordinador: crea un pedido libre. `items` es JSON: [{ description, quantity | null }] (la cantidad es opcional).
export async function createFreeRequest(formData: FormData) {
  const { supabase } = await requireRole('coordinator')
  const requestedBack = text(formData, 'back')
  const back = (BACK_PATHS as readonly string[]).includes(requestedBack) ? requestedBack : '/solicitudes/nueva?modo=libre'
  const failTo = (code: FeedbackCode): never => redirectAfterAction(withFeedback(back, 'error', code))

  const comment = text(formData, 'comment').trim()
  if (comment && !freeRequestTextSchema.safeParse(comment).success) failTo('pedido-libre-datos-invalidos')

  let items: unknown = null
  try {
    items = JSON.parse(text(formData, 'items'))
  } catch {
    items = null
  }
  const parsed = freeRequestLinesSchema.safeParse(items)
  if (!parsed.success) return failTo('pedido-libre-datos-invalidos')

  // Desde la migración 202612010005 el pedido se crea como solicitud del rubro compras_generales.
  const { data: id, error } = await supabase.rpc('create_compras_generales_request', {
    p_comment: comment || null,
    p_lines: parsed.data.map((line) => ({ description: line.description, quantity: line.quantity })),
  })
  if (error || !id) failTo(freeRequestErrorCode(error?.message, 'pedido-libre-datos-invalidos'))

  revalidatePath('/solicitudes')
  // Desde Nueva solicitud, la confirmación queda en ese mismo recorrido; si no, va al detalle del pedido.
  if (back === '/solicitudes/nueva?modo=libre') redirectAfterAction(`/solicitudes/nueva?modo=libre&libre_enviado=${id as string}`)
  redirectAfterAction(withFeedback(detailHref(id as string), 'success', 'pedido-libre-creado'))
}

// Admin: registra una entrega. El form manda `qty:<lineId>` (ítems con cantidad) y `pick:<lineId>`
// (ítems completos marcados). Solo entra lo que trae valor.
export async function registerFreeDelivery(freeRequestId: string, formData: FormData) {
  const { supabase } = await requireRole('admin')
  const id = uuidSchema.safeParse(freeRequestId)
  if (!id.success) fail(null, 'pedido-libre-no-encontrado')

  const lines: { line_id: string; quantity?: number }[] = []
  for (const [key, value] of formData.entries()) {
    if (typeof value !== 'string') continue
    if (key.startsWith('pick:') && value === 'on') {
      lines.push({ line_id: key.slice(5) })
    } else if (key.startsWith('qty:') && value.trim() !== '') {
      const quantity = Number(value.replace(',', '.'))
      lines.push({ line_id: key.slice(4), quantity })
    }
  }
  if (lines.length === 0) fail(id.data, 'pedido-libre-entrega-vacia')

  const comment = text(formData, 'comment').trim()
  const { error } = await supabase.rpc('register_free_delivery', {
    p_free_request_id: id.data,
    p_lines: lines,
    p_comment: comment || null,
  })
  if (error) fail(id.data, freeRequestErrorCode(error.message, 'pedido-libre-datos-invalidos'))

  revalidatePath('/solicitudes')
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'pedido-libre-entrega-registrada'))
}

// Coordinador del centro: confirma una entrega. El form manda `line:<deliveryLineId>` por cada línea,
// más `received:<deliveryLineId>` (ítems con cantidad) y `reason:<deliveryLineId>` (si hay diferencia).
export async function confirmFreeDelivery(freeRequestId: string, deliveryId: string, formData: FormData) {
  const { supabase } = await requireRole('coordinator')
  const id = uuidSchema.safeParse(freeRequestId)
  const delivery = uuidSchema.safeParse(deliveryId)
  if (!id.success || !delivery.success) fail(null, 'pedido-libre-no-encontrado')

  const lines: { delivery_line_id: string; received_quantity?: number; reason?: string }[] = []
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith('line:') || typeof value !== 'string') continue
    const lineId = key.slice(5)
    const received = text(formData, `received:${lineId}`).trim()
    const reason = text(formData, `reason:${lineId}`).trim()
    lines.push({
      delivery_line_id: lineId,
      ...(received !== '' ? { received_quantity: Number(received.replace(',', '.')) } : {}),
      ...(reason !== '' ? { reason } : {}),
    })
  }

  const { error } = await supabase.rpc('confirm_free_delivery', { p_delivery_id: delivery.data, p_lines: lines })
  if (error) fail(id.data, freeRequestErrorCode(error.message, 'pedido-libre-recepcion-invalida'))

  revalidatePath('/solicitudes')
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'pedido-libre-recepcion-confirmada'))
}

// Admin: anula una entrega con motivo (solo si el centro todavía no confirmó nada).
export async function voidFreeDelivery(freeRequestId: string, deliveryId: string, formData: FormData) {
  const { supabase } = await requireRole('admin')
  const id = uuidSchema.safeParse(freeRequestId)
  const delivery = uuidSchema.safeParse(deliveryId)
  if (!id.success || !delivery.success) fail(null, 'pedido-libre-no-encontrado')

  const { error } = await supabase.rpc('void_free_delivery', { p_delivery_id: delivery.data, p_reason: text(formData, 'reason').trim() })
  if (error) fail(id.data, freeRequestErrorCode(error.message, 'pedido-libre-motivo-requerido'))

  revalidatePath('/solicitudes')
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'pedido-libre-entrega-anulada'))
}

// Admin: cierra lo pendiente con motivo.
export async function closeFreeRequest(freeRequestId: string, formData: FormData) {
  const { supabase } = await requireRole('admin')
  const id = uuidSchema.safeParse(freeRequestId)
  if (!id.success) fail(null, 'pedido-libre-no-encontrado')

  const { error } = await supabase.rpc('close_free_request', { p_free_request_id: id.data, p_reason: text(formData, 'reason').trim() })
  if (error) fail(id.data, freeRequestErrorCode(error.message, 'pedido-libre-motivo-requerido'))

  revalidatePath('/solicitudes')
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'pedido-libre-cerrado-ok'))
}

// Cierre por producto (solo admin): lo pendiente de las líneas elegidas queda cerrado con el motivo.
// Los productos cerrados no admiten entregas. La RPC vuelve a validar todo.
export async function closeFreeLines(freeRequestId: string, formData: FormData) {
  const { supabase } = await requireRole('admin')
  const id = uuidSchema.safeParse(freeRequestId)
  if (!id.success) fail(null, 'pedido-libre-no-encontrado')

  // Mismo nombre de campo que el selector de catálogo (ClosePendingItems): name="item".
  const lineIds = formData.getAll('item').map((value) => uuidSchema.safeParse(value))
  if (lineIds.some((line) => !line.success)) fail(id.data, 'pedido-libre-datos-invalidos')

  const { error } = await supabase.rpc('close_free_request_lines', {
    p_free_request_id: id.data,
    p_line_ids: lineIds.map((line) => (line.success ? line.data : '')),
    p_reason: text(formData, 'reason').trim(),
  })
  if (error) fail(id.data, freeRequestErrorCode(error.message, 'pedido-libre-motivo-requerido'))

  revalidatePath('/solicitudes')
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'pedido-libre-lineas-cerradas'))
}

// Diferencia de recepción (solo admin): «reenviar» devuelve lo que faltó a pendiente; «cerrar» lo da por cerrado.
export async function resolveFreeReceiptDifference(freeRequestId: string, formData: FormData) {
  const { supabase } = await requireRole('admin')
  const id = uuidSchema.safeParse(freeRequestId)
  if (!id.success) fail(null, 'pedido-libre-no-encontrado')

  const receipt = uuidSchema.safeParse(text(formData, 'receipt_id'))
  const resolution = text(formData, 'resolution')
  if (!receipt.success || (resolution !== 'reenviar' && resolution !== 'cerrar')) fail(id.data, 'pedido-libre-datos-invalidos')

  const { error } = await supabase.rpc('resolve_free_receipt_difference', {
    p_receipt_id: receipt.data,
    p_resolution: resolution,
    p_note: text(formData, 'note').trim(),
  })
  if (error) fail(id.data, freeRequestErrorCode(error.message, 'pedido-libre-datos-invalidos'))

  revalidatePath('/solicitudes')
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'pedido-libre-diferencia-resuelta'))
}

// Anular el cierre de un producto (solo admin): lo pendiente de ese producto vuelve a estar disponible.
export async function voidFreeLineClosure(freeRequestId: string, formData: FormData) {
  const { supabase } = await requireRole('admin')
  const id = uuidSchema.safeParse(freeRequestId)
  if (!id.success) fail(null, 'pedido-libre-no-encontrado')

  const line = uuidSchema.safeParse(text(formData, 'line_id'))
  if (!line.success) fail(id.data, 'pedido-libre-datos-invalidos')

  const { error } = await supabase.rpc('void_free_line_closure', { p_line_id: line.data, p_reason: text(formData, 'reason').trim() })
  if (error) fail(id.data, freeRequestErrorCode(error.message, 'pedido-libre-motivo-requerido'))

  revalidatePath('/solicitudes')
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'pedido-libre-cierre-anulado'))
}

// Cancelación (admin, o coordinador de su centro) sin entregas activas: queda cerrado con motivo "cancelada".
export async function cancelFreeRequest(freeRequestId: string) {
  const { supabase } = await requireSession()
  const id = uuidSchema.safeParse(freeRequestId)
  if (!id.success) fail(null, 'pedido-libre-no-encontrado')

  const { error } = await supabase.rpc('cancel_free_request', { p_free_request_id: id.data })
  if (error) fail(id.data, freeRequestErrorCode(error.message, 'pedido-libre-sin-permiso'))

  revalidatePath('/solicitudes')
  redirectAfterAction(withFeedback('/solicitudes', 'success', 'pedido-libre-cancelado'))
}

// Requerimiento de compra desde el detalle (solo admin): registra o corrige el número que dio el sistema
// de compras. Sin entregas el pedido pasa a "En compras". La RPC vuelve a validar rol y estado.
export async function setFreePurchaseRequirement(formData: FormData) {
  const id = uuidSchema.safeParse(text(formData, 'request_id'))
  if (!id.success) redirectAfterAction(withFeedback('/solicitudes', 'error', 'pedido-libre-no-encontrado'))

  const number = z.string().trim().min(1).max(PURCHASE_REQUIREMENT_MAX_LENGTH).safeParse(text(formData, 'requirement_number'))
  if (!number.success) fail(id.data, 'requerimiento-invalido')

  const { supabase } = await requireRole('admin')
  const { error } = await supabase.rpc('set_free_purchase_requirement', { target_free_request_id: id.data, requirement_number: number.data })
  if (error) fail(id.data, freeRequestErrorCode(error.message, managementErrorCode(error, 'gestion-error')))

  revalidatePath('/solicitudes')
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'requerimiento-guardado'))
}

// Observaciones: admin, compras o coordinador del centro (la RPC vuelve a validar).
export async function addFreeRequestObservation(freeRequestId: string, formData: FormData) {
  const { supabase } = await requireSession()
  const id = uuidSchema.safeParse(freeRequestId)
  if (!id.success) fail(null, 'pedido-libre-no-encontrado')

  const { error } = await supabase.rpc('add_free_request_observation', { p_free_request_id: id.data, p_text: text(formData, 'text') })
  if (error) fail(id.data, freeRequestErrorCode(error.message, 'pedido-libre-datos-invalidos'))

  revalidatePath(detailHref(id.data))
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'pedido-libre-observacion-agregada'))
}

// Admin: adjunta el remito firmado de una entrega. El archivo viaja en formData (`file`, ya comprimido si es
// foto), se sube a la carpeta de la entrega y se registra. Si el registro falla, el archivo se borra.
export async function attachFreeSignedNote(freeRequestId: string, deliveryId: string, formData: FormData) {
  const { supabase } = await requireRole('admin')
  const id = uuidSchema.safeParse(freeRequestId)
  const delivery = uuidSchema.safeParse(deliveryId)
  if (!id.success || !delivery.success) fail(null, 'pedido-libre-no-encontrado')

  const file = formData.get('file')
  if (!(file instanceof File) || file.size === 0) fail(id.data, 'remito-requerido')
  if (!isSignedNoteType(file.type)) fail(id.data, 'remito-tipo-invalido')
  if (file.size > SIGNED_NOTE_MAX_BYTES) fail(id.data, 'remito-muy-grande')

  const path = signedNotePath(delivery.data, file.type)
  const { error: uploadError } = await supabase.storage.from(SIGNED_NOTES_BUCKET).upload(path, file, { contentType: file.type, upsert: false })
  if (uploadError) fail(id.data, 'remito-subida-error')

  const { error } = await supabase.rpc('register_free_signed_note', {
    p_delivery_id: delivery.data,
    p_path: path,
    p_content_type: file.type,
    p_size_bytes: file.size,
  })
  if (error) {
    await supabase.storage.from(SIGNED_NOTES_BUCKET).remove([path])
    fail(id.data, freeRequestErrorCode(error.message, 'remito-invalido'))
  }

  revalidatePath(detailHref(id.data))
  redirectAfterAction(withFeedback(detailHref(id.data), 'success', 'pedido-libre-remito-adjuntado'))
}
