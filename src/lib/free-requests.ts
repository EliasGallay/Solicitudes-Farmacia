import { z } from 'zod'
import type { FeedbackCode } from './feedback'

// Pedido libre (docs/plans/diseno-pedido-libre-coordinador.md). Los estados son un subconjunto de
// requestStatuses: se reutilizan sus labels (request-status.ts) y la función free_request_status.
export const FREE_REQUEST_LINES_MAX = 50
export const FREE_REQUEST_COMMENT_MAX_LENGTH = 500
export const FREE_LINE_DESCRIPTION_MAX_LENGTH = 300
export const FREE_QUANTITY_MAX = 99999999.99

// Debe coincidir con los checks de la base (202611300002_free_requests.sql).
export const freeRequestTextSchema = z.string().trim().min(1).max(FREE_REQUEST_COMMENT_MAX_LENGTH)

export type FreeRequestLineInput = { description: string; quantity: number | null }

// Una línea escrita a mano: "texto" o "2 x texto". La cantidad es opcional; sin ella el ítem se
// entrega completo. Devuelve null si la línea no tiene descripción usable.
const quantityPrefix = /^(\d{1,8}(?:[.,]\d{1,2})?)\s*[x×]\s+(.+)$/i

export function parseFreeRequestLine(raw: string): FreeRequestLineInput | null {
  const text = raw.trim()
  if (!text) return null
  const match = quantityPrefix.exec(text)
  if (match) {
    const quantity = Number(match[1].replace(',', '.'))
    const description = match[2].trim()
    if (!description || quantity <= 0) return null
    return { description, quantity }
  }
  return { description: text, quantity: null }
}

// Zod para la entrada ya parseada (server action). Mismos límites que las RPC.
export const freeRequestLineSchema = z.object({
  description: z.string().trim().min(1).max(FREE_LINE_DESCRIPTION_MAX_LENGTH),
  quantity: z.number().positive().max(FREE_QUANTITY_MAX).nullable(),
})

export const freeRequestLinesSchema = z.array(freeRequestLineSchema).min(1).max(FREE_REQUEST_LINES_MAX)

// Cantidad pendiente de una línea. Sin cantidad, el ítem es 1 unidad que se entrega una sola vez.
export function freeLinePending(requested: number | null, delivered: number): number {
  const total = requested ?? 1
  return Math.max(0, Math.round((total - delivered) * 100) / 100)
}

// Una confirmación con menos de lo entregado es una diferencia y exige motivo.
// Estado de una línea para la tabla de productos (mismos valores que StatusBadge de catálogo).
export type FreeLineStatus = 'pending' | 'partial' | 'completed' | 'closed'

export function freeLineStatus(delivered: number, pending: number, closed: boolean): FreeLineStatus {
  if (closed) return 'closed'
  if (pending === 0) return 'completed'
  return delivered > 0 ? 'partial' : 'pending'
}

export function freeReceiptNeedsReason(delivered: number, received: number): boolean {
  return received < delivered
}

const freeErrorCodes: Record<string, FeedbackCode> = {
  free_forbidden: 'pedido-libre-sin-permiso',
  free_invalid_comment: 'pedido-libre-datos-invalidos',
  free_invalid_lines: 'pedido-libre-datos-invalidos',
  free_invalid_line: 'pedido-libre-datos-invalidos',
  free_invalid_quantity: 'pedido-libre-cantidad-invalida',
  free_over_delivery: 'pedido-libre-sobreentrega',
  free_no_pending: 'pedido-libre-sin-pendiente',
  free_empty_delivery: 'pedido-libre-entrega-vacia',
  free_not_found: 'pedido-libre-no-encontrado',
  free_closed: 'pedido-libre-cerrado',
  free_already_closed: 'pedido-libre-cerrado',
  free_nothing_pending: 'pedido-libre-sin-pendiente',
  free_line_closed: 'pedido-libre-linea-cerrada',
  free_has_deliveries: 'pedido-libre-con-entregas',
  free_invalid_resolution: 'pedido-libre-datos-invalidos',
  free_no_difference: 'pedido-libre-sin-diferencia',
  free_difference_resolved: 'pedido-libre-diferencia-ya-resuelta',
  free_reason_required: 'pedido-libre-motivo-requerido',
  free_delivery_voided: 'pedido-libre-entrega-ya-anulada',
  free_already_confirmed: 'pedido-libre-ya-confirmado',
  free_invalid_receipt: 'pedido-libre-recepcion-invalida',
  free_difference_reason_required: 'pedido-libre-motivo-requerido',
  free_observation_invalid: 'pedido-libre-datos-invalidos',
  // Remitos firmados (202611300006_free_signed_notes.sql): mismos códigos que los pedidos normales.
  'remito-invalido': 'remito-invalido',
  'remito-tipo-invalido': 'remito-tipo-invalido',
  'remito-muy-grande': 'remito-muy-grande',
}

// Traduce el código corto que lanza una RPC de pedido libre. Cualquier otro error usa `fallback`.
export function freeRequestErrorCode(message: string | undefined, fallback: FeedbackCode): FeedbackCode {
  return message && Object.hasOwn(freeErrorCodes, message) ? freeErrorCodes[message] : fallback
}

// Filtros del listado (?estado=, ?centro=). El estado viene calculado en la base (free_request_statuses).
export type FreeRequestFilters = { estado?: string; centro?: string }

export function freeRequestMatches(filters: FreeRequestFilters, request: { healthCenterId: string; status: string }): boolean {
  if (filters.estado && request.status !== filters.estado) return false
  if (filters.centro && request.healthCenterId !== filters.centro) return false
  return true
}

// Eventos de la trazabilidad en orden cronológico. `at` es ISO 8601 en UTC, así que ordena como texto.
// `extra`: contenido opcional del evento (por ejemplo, los botones de una entrega en el historial).
export type FreeTimelineEvent<Extra = never> = { at: string; actor: string | null; text: string; extra?: Extra }

export function sortFreeTimeline<T extends { at: string }>(events: T[]): T[] {
  return [...events].sort((a, b) => a.at.localeCompare(b.at))
}
