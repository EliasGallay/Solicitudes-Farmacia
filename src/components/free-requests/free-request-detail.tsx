import Link from 'next/link'
import { redirect } from 'next/navigation'
import type { ReactNode } from 'react'
import { Ban, CircleCheck, Clock, FilePlus2, FileText, MessageSquare, Package, PackageCheck, PackageX, Printer, RotateCcw, ShoppingCart, Truck, TriangleAlert, Undo2, type LucideIcon } from 'lucide-react'
import { z } from 'zod'
import { BackButton } from '@/components/back-button'
import { ConfirmSubmit } from '@/components/confirm-submit'
import { SignedNoteThumbnails } from '@/components/deliveries/signed-notes'
import { EmptyState } from '@/components/empty-state'
import { FormError } from '@/components/form-feedback'
import { FreeSignedNoteForm } from '@/components/free-requests/free-signed-note-form'
import { MetricCard } from '@/components/metric-card'
import { PageHeader } from '@/components/page-header'
import { DeliveryProgress } from '@/components/requests/delivery-progress'
import { PurchaseRequirementCard, type PurchaseRequirement } from '@/components/requests/purchase-requirement'
import { RequestProductsTable } from '@/components/requests/request-products-table'
import { StatusBadge } from '@/components/status-badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { addFreeRequestObservation, cancelFreeRequest, resolveFreeReceiptDifference, setFreePurchaseRequirement, voidFreeDelivery, voidFreeLineClosure } from '@/app/free-request-actions'
import { feedbackMessage } from '@/lib/feedback'
import { freeLinePending, freeLineStatus, FREE_REQUEST_COMMENT_MAX_LENGTH, sortFreeTimeline } from '@/lib/free-requests'
import { getFreeSignedNotes } from '@/lib/signed-notes'
import { requestStatusSchema, type RequestStatus } from '@/lib/request-status'
import { formatDateTime, formatDeliveryNumber, formatRequestNumber } from '@/lib/requests'
import { requireSession } from '@/lib/session'
import { cn } from '@/lib/utils'

type Receipt = {
  id: string
  received_by: string
  received_quantity: number | null
  difference_reason: string | null
  received_at: string
  resolution: 'reenviar' | 'cerrar' | null
  resolution_note: string | null
  resolved_at: string | null
  resolved_by: string | null
}
type DeliveryLine = { id: string; free_request_line_id: string; delivered_quantity: number; receipt: Receipt | Receipt[] | null }

// PostgREST devuelve la relación 1 a 1 como objeto o como arreglo según el caso.
const one = <T,>(value: T | T[] | null | undefined): T | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null))

// Un evento del historial: mismo armado que el de catálogo (ícono, título, detalle y acciones).
type HistoryItem = { at: string; icon: LucideIcon; tone: string; title: string; detail?: string; extra?: ReactNode }

// Detalle de un pedido de compra general. Se muestra dentro de /solicitudes/[id] con el mismo orden que una
// solicitud de catálogo: encabezado con acciones, métricas, progreso, productos, diferencias, historial.
// Las acciones (entregar, cerrar, recibir) son botones que van a su página. Entregas, recepciones,
// diferencias y cierres viven en el historial, con sus botones, como en catálogo.
export async function FreeRequestDetailView({ id: rawId, feedback }: { id: string; feedback: { error?: string; success?: string } }) {
  const { supabase, role, healthCenterId } = await requireSession()
  if (role !== 'coordinator' && role !== 'admin' && role !== 'purchasing') redirect('/')

  const id = z.string().uuid().safeParse(rawId)
  if (!id.success) return <><BackButton fallback="/solicitudes" /><EmptyState title="Pedido no encontrado" /></>

  const [{ data: request }, { data: lines }, { data: deliveries }, { data: observations }, { data: status }, { data: names }, notes] = await Promise.all([
    supabase.from('free_requests').select('id, request_number, created_at, created_by, comment, closed_at, closed_by, close_reason, health_center_id, health_center:health_centers(name), purchase_requirement_number, purchase_requirement_at, purchase_requirement_by').eq('id', id.data).maybeSingle(),
    supabase.from('free_request_lines').select('id, position, description, requested_quantity, closed_at, closed_by, close_reason, closure_voided_at, closure_voided_by, closure_void_reason').eq('free_request_id', id.data).order('position'),
    supabase
      .from('free_request_deliveries')
      .select('id, delivery_number, delivered_at, delivered_by, comment, voided_at, voided_by, void_reason, lines:free_request_delivery_lines(id, free_request_line_id, delivered_quantity, receipt:free_request_line_receipts(id, received_by, received_quantity, difference_reason, received_at, resolution, resolution_note, resolved_at, resolved_by))')
      .eq('free_request_id', id.data)
      .order('delivered_at'),
    supabase.from('free_request_observations').select('id, body, author_id, created_at').eq('free_request_id', id.data).order('created_at'),
    supabase.rpc('free_request_status', { target_id: id.data }),
    supabase.rpc('free_request_actor_names', { target_free_request_id: id.data }),
    getFreeSignedNotes(supabase, id.data),
  ])

  if (!request) return <><BackButton fallback="/solicitudes" /><EmptyState title="Pedido no encontrado">Puede que no tengas acceso o que ya no exista.</EmptyState></>

  const nameOf = new Map<string, string>((names ?? []).map((row: { user_id: string; full_name: string }) => [row.user_id, row.full_name] as const))
  const who = (userId: string | null | undefined) => (userId ? (nameOf.get(userId) ?? 'Usuario') : null)
  const center = one(request.health_center as { name: string } | { name: string }[] | null)
  const currentStatus = requestStatusSchema.catch('pending').parse(status) as RequestStatus
  const closed = request.closed_at !== null
  const cancelled = closed && request.close_reason === 'cancelada'
  const activeDeliveries = (deliveries ?? []).filter((delivery) => delivery.voided_at === null)
  const lineName = new Map((lines ?? []).map((line) => [line.id, line.description] as const))

  // Entregado y devuelto al pendiente por línea (entregas activas). Lo que volvió al pendiente ya no cuenta como entregado.
  const deliveredByLine = new Map<string, number>()
  const returnedByLine = new Map<string, number>()
  for (const delivery of activeDeliveries) {
    for (const line of (delivery.lines ?? []) as DeliveryLine[]) {
      deliveredByLine.set(line.free_request_line_id, (deliveredByLine.get(line.free_request_line_id) ?? 0) + Number(line.delivered_quantity))
      const receipt = one(line.receipt)
      if (receipt?.resolution === 'reenviar' && receipt.received_quantity !== null) {
        returnedByLine.set(line.free_request_line_id, (returnedByLine.get(line.free_request_line_id) ?? 0) + Number(line.delivered_quantity) - Number(receipt.received_quantity))
      }
    }
  }

  // Cada línea con su estado: cerrada si se cerró el producto o el pedido entero. Lo cerrado no cuenta como pendiente.
  const rows = (lines ?? []).map((line) => {
    const isClosed = closed || line.closed_at !== null
    const delivered = (deliveredByLine.get(line.id) ?? 0) - (returnedByLine.get(line.id) ?? 0)
    const pending = freeLinePending(line.requested_quantity, delivered)
    return {
      line,
      isClosed,
      requested: line.requested_quantity ?? 1,
      delivered: Math.min(delivered, line.requested_quantity ?? 1),
      pending: isClosed ? 0 : pending,
      closedQuantity: isClosed ? pending : 0,
      status: freeLineStatus(delivered, pending, isClosed),
    }
  })
  const openRows = rows.filter((row) => !row.isClosed && row.pending > 0)

  // Totales para las métricas y la barra de progreso, con la misma regla que una solicitud de catálogo.
  const requestedUnits = rows.reduce((total, row) => total + row.requested, 0)
  const deliveredUnits = rows.reduce((total, row) => total + row.delivered, 0)
  const pendingUnits = rows.reduce((total, row) => total + row.pending, 0)

  // Requerimiento de compra: igual que en catálogo, el admin lo carga mientras haya pendiente.
  const requirement: PurchaseRequirement | null = request.purchase_requirement_number
    ? { number: request.purchase_requirement_number, at: request.purchase_requirement_at as string, by: who(request.purchase_requirement_by) ?? 'Usuario' }
    : null

  // Diferencias de recepción sin resolver (solo admin): volver a pendiente o cerrar faltante.
  const openDifferences = activeDeliveries.flatMap((delivery) =>
    ((delivery.lines ?? []) as DeliveryLine[]).flatMap((line) => {
      const receipt = one(line.receipt)
      if (!receipt || !receipt.difference_reason || receipt.resolution) return []
      return [{ receipt, delivery, name: lineName.get(line.free_request_line_id) ?? 'Producto', delivered: Number(line.delivered_quantity) }]
    }),
  )

  const isAdmin = role === 'admin'
  const isOwnCoordinator = role === 'coordinator' && request.health_center_id === healthCenterId
  const canDeliver = isAdmin && !closed && openRows.length > 0
  const canCloseLines = isAdmin && !closed && openRows.length > 0
  const canCancel = (isAdmin || isOwnCoordinator) && !closed && activeDeliveries.length === 0
  const confirmable = isOwnCoordinator ? activeDeliveries.filter((delivery) => ((delivery.lines ?? []) as DeliveryLine[]).some((line) => !one(line.receipt))) : []
  const canConfirm = confirmable.length > 0
  const canObserve = isAdmin || role === 'purchasing' || isOwnCoordinator
  const observeAction = addFreeRequestObservation.bind(null, id.data)
  const cancelAction = cancelFreeRequest.bind(null, id.data)
  const resolveAction = resolveFreeReceiptDifference.bind(null, id.data)
  const voidLineAction = voidFreeLineClosure.bind(null, id.data)

  const actions = canDeliver || canCloseLines || canConfirm || canCancel
    ? (
      <div className="flex flex-col gap-2 sm:flex-row">
        {canDeliver && <Link href={`/solicitudes/${id.data}/entregar`} className={buttonVariants()}><Truck />Registrar entrega</Link>}
        {canCloseLines && <Link href={`/solicitudes/${id.data}/cerrar`} className={buttonVariants({ variant: 'secondary' })}><PackageX />Cerrar pendiente</Link>}
        {canConfirm && <Link href={`/solicitudes/${id.data}/recibir`} className={buttonVariants()}><PackageCheck />Confirmar recepción</Link>}
        {canCancel && (
          <form action={cancelAction}>
            <ConfirmSubmit variant="secondary" className="w-full sm:w-auto" tone="destructive" title="Cancelar la solicitud" description="No se va a entregar ningún producto y no se puede deshacer. Si necesitás algo, vas a tener que hacer una solicitud nueva." confirmLabel="Cancelar solicitud">
              <Ban />Cancelar solicitud
            </ConfirmSubmit>
          </form>
        )}
      </div>
    )
    : undefined

  // Historial: un evento por cada acción registrada, con quién la hizo. Mismo orden cronológico que catálogo.
  const by = (text: string, userId: string | null | undefined) => {
    const actor = who(userId)
    return actor ? `${text} por ${actor}` : text
  }
  const items: HistoryItem[] = [{ at: request.created_at, icon: FilePlus2, tone: 'bg-primary-100 text-primary-600', title: by('Solicitud creada', request.created_by), detail: request.comment ? `Observación inicial: ${request.comment}` : undefined }]

  if (requirement) items.push({ at: requirement.at, icon: ShoppingCart, tone: 'bg-warning-muted text-warning', title: `Requerimiento de compra N° ${requirement.number} registrado por ${requirement.by}` })

  for (const delivery of deliveries ?? []) {
    const deliveryLines = (delivery.lines ?? []) as DeliveryLine[]
    const voided = delivery.voided_at !== null
    const receipts = deliveryLines.map((line) => one(line.receipt)).filter((receipt): receipt is Receipt => receipt !== null)
    const hasReceipts = receipts.length > 0
    const deliveryNotes = notes.filter((note) => note.deliveryId === delivery.id)
    const units = deliveryLines.reduce((total, line) => total + Number(line.delivered_quantity), 0)

    items.push({
      at: delivery.delivered_at,
      icon: Truck,
      tone: voided ? 'bg-surface-muted text-foreground-secondary' : 'bg-success-muted text-success',
      title: by(`Entrega ${formatDeliveryNumber(delivery.delivery_number)} registrada${voided ? ' (anulada)' : ''}`, delivery.delivered_by),
      detail: [`${units} ${units === 1 ? 'unidad' : 'unidades'} en ${deliveryLines.length} ${deliveryLines.length === 1 ? 'producto' : 'productos'}`, delivery.comment].filter(Boolean).join(' · '),
      extra: (
        <div className="mt-2 flex flex-col gap-3">
          <ul className="text-sm text-foreground-secondary">
            {deliveryLines.map((line) => (
              <li key={line.id}>{lineName.get(line.free_request_line_id)}: {line.delivered_quantity}</li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            {!voided && <Link href={`/remitos/${delivery.id}`} target="_blank" className={buttonVariants({ variant: 'secondary', size: 'sm' })}><Printer />Remito</Link>}
            {!voided && hasReceipts && <Link href={`/recepciones/${delivery.id}`} target="_blank" className={buttonVariants({ variant: 'secondary', size: 'sm' })}><Printer />Constancia de recepción</Link>}
          </div>
          {deliveryNotes.length > 0 && <SignedNoteThumbnails notes={deliveryNotes} />}
          {isAdmin && !voided && (
            <details className="group">
              <summary className="cursor-pointer text-sm font-medium text-primary-600 hover:underline">Adjuntar remito firmado</summary>
              <div className="mt-3"><FreeSignedNoteForm freeRequestId={id.data} deliveryId={delivery.id} /></div>
            </details>
          )}
          {isAdmin && !voided && !hasReceipts && !closed && (
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-danger hover:underline"><Undo2 className="size-4" aria-hidden />Anular esta entrega</summary>
              <form action={voidFreeDelivery.bind(null, id.data, delivery.id)} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                <Input name="reason" required maxLength={500} aria-label="Motivo de la anulación" placeholder="Motivo (obligatorio)" className="min-w-0 flex-1" />
                <ConfirmSubmit variant="destructive" size="sm" title="Anular la entrega" description="Sus cantidades vuelven a quedar pendientes en la solicitud. La entrega queda en el historial como anulada." confirmLabel="Anular entrega">Anular</ConfirmSubmit>
              </form>
            </details>
          )}
        </div>
      ),
    })

    if (voided) items.push({ at: delivery.voided_at as string, icon: Undo2, tone: 'bg-danger-muted text-danger', title: by(`Entrega ${formatDeliveryNumber(delivery.delivery_number)} anulada`, delivery.voided_by), detail: delivery.void_reason ?? undefined })

    // Una confirmación del centro: las líneas que confirmó en la misma entrega, con sus diferencias.
    if (hasReceipts) {
      const latest = receipts.reduce((max, receipt) => (receipt.received_at > max.received_at ? receipt : max))
      const withDifference = receipts.some((receipt) => receipt.difference_reason)
      items.push({
        at: latest.received_at,
        icon: withDifference ? TriangleAlert : PackageCheck,
        tone: withDifference ? 'bg-warning-muted text-warning' : 'bg-success-muted text-success',
        title: by(withDifference ? 'Recepción con diferencia' : 'Recepción confirmada', latest.received_by),
        detail: deliveryLines.filter((line) => one(line.receipt)).map((line) => {
          const receipt = one(line.receipt) as Receipt
          const name = lineName.get(line.free_request_line_id)
          if (receipt.received_quantity === null || receipt.received_quantity >= line.delivered_quantity) return `${name} (${line.delivered_quantity})`
          return `${name}: recibido ${receipt.received_quantity} de ${line.delivered_quantity}${receipt.difference_reason ? ` («${receipt.difference_reason}»)` : ''}`
        }).join(' · '),
      })
    }

    // Diferencias ya resueltas: volver a pendiente o cerrar faltante.
    for (const line of deliveryLines) {
      const receipt = one(line.receipt)
      if (!receipt?.resolution || !receipt.resolved_at) continue
      const missing = Number(line.delivered_quantity) - Number(receipt.received_quantity ?? 0)
      items.push({
        at: receipt.resolved_at,
        icon: receipt.resolution === 'reenviar' ? RotateCcw : CircleCheck,
        tone: 'bg-surface-muted text-foreground-secondary',
        title: by(`Diferencia resuelta: ${receipt.resolution === 'reenviar' ? 'volver a pendiente' : 'cerrar faltante'}`, receipt.resolved_by),
        detail: [`${lineName.get(line.free_request_line_id)} (faltaron ${missing})`, receipt.resolution_note].filter(Boolean).join(' · '),
      })
    }
  }

  for (const observation of observations ?? []) {
    items.push({ at: observation.created_at, icon: MessageSquare, tone: 'bg-info-muted text-info', title: by('Comentario', observation.author_id), detail: observation.body })
  }

  // Productos cerrados (y su anulación): el admin puede anular un cierre mientras el pedido siga abierto.
  for (const line of lines ?? []) {
    if (line.closed_at) {
      items.push({
        at: line.closed_at,
        icon: CircleCheck,
        tone: 'bg-surface-muted text-foreground-secondary',
        title: by(`Pendiente cerrado: ${line.description}`, line.closed_by),
        detail: line.close_reason ?? undefined,
        extra: isAdmin && !closed ? (
          <details className="group mt-2">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-danger hover:underline"><Undo2 className="size-4" aria-hidden />Anular este cierre</summary>
            <form action={voidLineAction} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <input type="hidden" name="line_id" value={line.id} />
              <Input name="reason" required maxLength={500} aria-label="Motivo de la anulación del cierre" placeholder="Motivo (obligatorio)" className="min-w-0 flex-1" />
              <ConfirmSubmit variant="destructive" size="sm" title="Anular el cierre" description="Lo pendiente de este producto vuelve a estar disponible. El cierre queda en el historial como anulado." confirmLabel="Anular cierre">Anular</ConfirmSubmit>
            </form>
          </details>
        ) : undefined,
      })
    }
    if (line.closure_voided_at) {
      items.push({ at: line.closure_voided_at, icon: Undo2, tone: 'bg-danger-muted text-danger', title: by(`Cierre anulado: ${line.description}`, line.closure_voided_by), detail: line.closure_void_reason ?? undefined })
    }
  }

  if (request.closed_at) {
    items.push({
      at: request.closed_at,
      icon: cancelled ? Ban : CircleCheck,
      tone: 'bg-surface-muted text-foreground-secondary',
      title: by(cancelled ? 'Solicitud cancelada' : 'Solicitud cerrada', request.closed_by),
      detail: request.close_reason ?? undefined,
    })
  }

  return (
    <>
      <BackButton fallback="/solicitudes" />
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-3">Solicitud {formatRequestNumber(request.request_number)}<StatusBadge status={currentStatus} purchase={Boolean(requirement)} /></span>}
        description={
          <span className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-1">
            <span>Fecha de solicitud: {formatDateTime(request.created_at)}</span>
            {who(request.created_by) && <><span aria-hidden className="hidden sm:inline">·</span><span>Solicitado por: <span className="font-semibold text-foreground">{who(request.created_by)}</span></span></>}
            <span aria-hidden className="hidden sm:inline">·</span>
            <span>Rubro: Compras generales</span>
            {center?.name && <><span aria-hidden className="hidden sm:inline">·</span><span>Centro: <span className="font-semibold text-foreground">{center.name}</span></span></>}
            {requirement && <><span aria-hidden className="hidden sm:inline">·</span><span>Requerimiento de compra: <span className="font-semibold text-foreground tabular-nums">{requirement.number}</span></span></>}
          </span>
        }
        actions={actions}
      />
      {feedbackMessage(feedback.error) && <div className="-mt-4 mb-6"><FormError>{feedbackMessage(feedback.error)}</FormError></div>}
      {feedbackMessage(feedback.success) && <div className="-mt-4 mb-6 rounded-md border border-success p-3 text-sm text-success">{feedbackMessage(feedback.success)}</div>}

      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <MetricCard icon={Package} value={rows.length} label="Productos solicitados" />
        <MetricCard icon={FileText} value={requestedUnits} label="Unidades solicitadas" />
        <MetricCard icon={Truck} value={deliveredUnits} label="Unidades entregadas" />
        <MetricCard icon={Clock} value={pendingUnits} label="Unidades pendientes" tone="warning" />
      </div>
      <div className="mb-6">
        <DeliveryProgress requested={requestedUnits} delivered={deliveredUnits} pending={pendingUnits} />
      </div>

      {isAdmin && !closed && pendingUnits > 0 && <PurchaseRequirementCard requestId={id.data} requirement={requirement} action={setFreePurchaseRequirement} />}

      {isAdmin && openDifferences.length > 0 && (
        <Card className="mb-6 border-warning">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><TriangleAlert className="size-5 text-warning" aria-hidden />Diferencias en la recepción</CardTitle>
            <CardDescription>El centro informó una cantidad recibida menor a la entregada. Mientras no se resuelva, la solicitud no se da por recibida.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {openDifferences.map(({ receipt, delivery, name, delivered }) => {
                const missing = delivered - Number(receipt.received_quantity ?? 0)
                return (
                  <li key={receipt.id} className="flex flex-col gap-3 p-4">
                    <div>
                      <p className="text-sm font-semibold">{name}</p>
                      <p className="text-sm text-foreground-secondary">
                        Remito {formatDeliveryNumber(delivery.delivery_number)}: entregado <span className="font-semibold text-foreground tabular-nums">{delivered}</span>, recibido <span className="font-semibold text-foreground tabular-nums">{receipt.received_quantity}</span> · <span className="font-semibold text-warning">faltante: {missing}</span>
                      </p>
                      <p className="mt-1 text-sm">«{receipt.difference_reason}» <span className="text-foreground-secondary">— {who(receipt.received_by)}, {formatDateTime(receipt.received_at)}</span></p>
                    </div>
                    <form action={resolveAction} className="flex flex-col gap-2 lg:flex-row lg:items-center">
                      <input type="hidden" name="receipt_id" value={receipt.id} />
                      <Input name="note" maxLength={500} aria-label={`Nota sobre la diferencia de ${name}`} placeholder="Nota (opcional)" className="min-w-0 flex-1" />
                      <div className="grid grid-cols-2 gap-2 lg:flex">
                        <ConfirmSubmit name="resolution" value="reenviar" variant="secondary" size="sm" tone="default" title="Volver a pendiente" description={`Las ${missing} unidades que faltaron de ${name} vuelven a quedar pendientes para registrar una nueva entrega.`}>
                          <RotateCcw />Volver a pendiente
                        </ConfirmSubmit>
                        <ConfirmSubmit name="resolution" value="cerrar" variant="destructive" size="sm" title="Cerrar faltante" description={`Las ${missing} unidades que faltaron de ${name} se cierran y no se van a reenviar.`}>
                          Cerrar faltante
                        </ConfirmSubmit>
                      </div>
                    </form>
                  </li>
                )
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Productos</CardTitle>
        </CardHeader>
        <CardContent>
          <RequestProductsTable
            items={rows.map((row) => ({
              id: row.line.id,
              name: row.line.description,
              type: null,
              presentation: '',
              requested: row.requested,
              delivered: row.delivered,
              closed: row.closedQuantity,
              pending: row.pending,
              status: row.status,
            }))}
          />
        </CardContent>
      </Card>

      {closed && request.close_reason && <p className="mb-6 text-sm text-foreground-secondary">{cancelled ? 'Cancelado' : 'Cerrada'}: {request.close_reason}</p>}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Historial</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="relative flex flex-col gap-5">
            {sortFreeTimeline(items).map((event, index, all) => (
              <li key={`${event.at}-${index}`} className="relative flex gap-3">
                {index < all.length - 1 && <span className="absolute top-9 bottom-[-1.25rem] left-4 w-px bg-border" aria-hidden />}
                <span className={cn('relative flex size-8 shrink-0 items-center justify-center rounded-full', event.tone)}><event.icon className="size-4" aria-hidden /></span>
                <div className="min-w-0 flex-1 pt-1">
                  <p className="text-sm leading-5 font-semibold text-foreground">{event.title}</p>
                  <p className="text-xs leading-4 text-foreground-secondary">{formatDateTime(event.at)}</p>
                  {event.detail && <p className="mt-1 text-sm break-words whitespace-pre-wrap text-foreground-secondary">{event.detail}</p>}
                  {event.extra}
                </div>
              </li>
            ))}
          </ol>
          {canObserve && (
            <form action={observeAction} className="mt-6 flex flex-col gap-2 border-t border-border pt-5 sm:flex-row">
              <Input name="text" required maxLength={FREE_REQUEST_COMMENT_MAX_LENGTH} aria-label="Comentario para el historial" placeholder="Agregá un comentario al historial" className="min-w-0 flex-1" />
              <Button type="submit" variant="secondary"><MessageSquare />Comentar</Button>
            </form>
          )}
        </CardContent>
      </Card>
    </>
  )
}
