import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Clock, FileText, Package, Truck } from 'lucide-react'
import { z } from 'zod'
import { BackButton } from '@/components/back-button'
import { SignedNoteThumbnails } from '@/components/deliveries/signed-notes'
import { EmptyState } from '@/components/empty-state'
import { FormError } from '@/components/form-feedback'
import { FreeSignedNoteForm } from '@/components/free-requests/free-signed-note-form'
import { MetricCard } from '@/components/metric-card'
import { PageHeader } from '@/components/page-header'
import { DeliveryProgress } from '@/components/requests/delivery-progress'
import { StatusBadge } from '@/components/status-badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { addFreeRequestObservation, closeFreeRequest, confirmFreeDelivery, registerFreeDelivery, voidFreeDelivery } from '@/app/free-request-actions'
import { feedbackMessage } from '@/lib/feedback'
import { freeLinePending, FREE_REQUEST_COMMENT_MAX_LENGTH, sortFreeTimeline, type FreeTimelineEvent } from '@/lib/free-requests'
import { getFreeSignedNotes } from '@/lib/signed-notes'
import { requestStatusSchema, type RequestStatus } from '@/lib/request-status'
import { formatDateTime, formatDeliveryNumber, formatRequestNumber } from '@/lib/requests'
import { requireSession } from '@/lib/session'

type Receipt = { received_by: string; received_quantity: number | null; difference_reason: string | null; received_at: string }
type DeliveryLine = { id: string; free_request_line_id: string; delivered_quantity: number; receipt: Receipt | Receipt[] | null }

// PostgREST devuelve la relación 1 a 1 como objeto o como arreglo según el caso.
const one = <T,>(value: T | T[] | null | undefined): T | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null))

// Detalle de un pedido de compra general. Se muestra dentro de /solicitudes/[id] con el mismo orden que una
// solicitud de catálogo: encabezado, métricas, progreso, productos, historial y observaciones.
export async function FreeRequestDetailView({ id: rawId, feedback }: { id: string; feedback: { error?: string; success?: string } }) {
  const { supabase, role, healthCenterId } = await requireSession()
  if (role !== 'coordinator' && role !== 'admin' && role !== 'purchasing') redirect('/')

  const id = z.string().uuid().safeParse(rawId)
  if (!id.success) return <><BackButton fallback="/solicitudes" /><EmptyState title="Pedido no encontrado" /></>

  const [{ data: request }, { data: lines }, { data: deliveries }, { data: observations }, { data: status }, { data: names }, notes] = await Promise.all([
    supabase.from('free_requests').select('id, request_number, created_at, created_by, comment, closed_at, closed_by, close_reason, health_center_id, health_center:health_centers(name)').eq('id', id.data).maybeSingle(),
    supabase.from('free_request_lines').select('id, position, description, requested_quantity').eq('free_request_id', id.data).order('position'),
    supabase
      .from('free_request_deliveries')
      .select('id, delivery_number, delivered_at, delivered_by, comment, voided_at, voided_by, void_reason, lines:free_request_delivery_lines(id, free_request_line_id, delivered_quantity, receipt:free_request_line_receipts(received_by, received_quantity, difference_reason, received_at))')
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
  const activeDeliveries = (deliveries ?? []).filter((delivery) => delivery.voided_at === null)

  // Entregado por línea, sumando solo entregas activas.
  const deliveredByLine = new Map<string, number>()
  for (const delivery of activeDeliveries) {
    for (const line of (delivery.lines ?? []) as DeliveryLine[]) {
      deliveredByLine.set(line.free_request_line_id, (deliveredByLine.get(line.free_request_line_id) ?? 0) + Number(line.delivered_quantity))
    }
  }

  // Totales para las métricas y la barra de progreso, con la misma regla que una solicitud de catálogo.
  const requestedUnits = (lines ?? []).reduce((total, line) => total + (line.requested_quantity ?? 1), 0)
  const deliveredUnits = (lines ?? []).reduce((total, line) => total + Math.min(deliveredByLine.get(line.id) ?? 0, line.requested_quantity ?? 1), 0)
  const pendingUnits = (lines ?? []).reduce((total, line) => total + freeLinePending(line.requested_quantity, deliveredByLine.get(line.id) ?? 0), 0)

  const isAdmin = role === 'admin'
  const isOwnCoordinator = role === 'coordinator' && request.health_center_id === healthCenterId
  const pendingLines = (lines ?? []).filter((line) => freeLinePending(line.requested_quantity, deliveredByLine.get(line.id) ?? 0) > 0)
  const canDeliver = isAdmin && !closed && pendingLines.length > 0
  const canClose = isAdmin && !closed && currentStatus !== 'received'
  const canObserve = isAdmin || role === 'purchasing' || isOwnCoordinator
  const confirmable = isOwnCoordinator ? activeDeliveries.filter((delivery) => ((delivery.lines ?? []) as DeliveryLine[]).some((line) => !one(line.receipt))) : []
  const registerAction = registerFreeDelivery.bind(null, id.data)
  const closeAction = closeFreeRequest.bind(null, id.data)
  const observeAction = addFreeRequestObservation.bind(null, id.data)

  // Historial: un evento por cada acción registrada, con el nombre de quien la hizo.
  const timeline: FreeTimelineEvent[] = [{ at: request.created_at, actor: who(request.created_by), text: 'Solicitud creada' }]
  for (const delivery of deliveries ?? []) {
    timeline.push({ at: delivery.delivered_at, actor: who(delivery.delivered_by), text: 'Entrega registrada' })
    if (delivery.voided_at) timeline.push({ at: delivery.voided_at, actor: who(delivery.voided_by), text: `Entrega anulada: ${delivery.void_reason}` })
    for (const line of (delivery.lines ?? []) as DeliveryLine[]) {
      const receipt = one(line.receipt)
      if (receipt) timeline.push({ at: receipt.received_at, actor: who(receipt.received_by), text: receipt.difference_reason ? `Recepción con diferencia: ${receipt.difference_reason}` : 'Recepción confirmada' })
    }
  }
  for (const note of notes) timeline.push({ at: note.createdAt, actor: who(note.createdBy), text: 'Remito firmado adjuntado' })
  for (const observation of observations ?? []) timeline.push({ at: observation.created_at, actor: who(observation.author_id), text: `Observación: ${observation.body}` })
  if (request.closed_at) timeline.push({ at: request.closed_at, actor: who(request.closed_by), text: `Solicitud cerrada: ${request.close_reason}` })

  return (
    <>
      <BackButton fallback="/solicitudes" />
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-3">Solicitud {formatRequestNumber(request.request_number)}<StatusBadge status={currentStatus} /></span>}
        description={
          <span className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-1">
            <span>Fecha de solicitud: {formatDateTime(request.created_at)}</span>
            {who(request.created_by) && <><span aria-hidden className="hidden sm:inline">·</span><span>Solicitado por: <span className="font-semibold text-foreground">{who(request.created_by)}</span></span></>}
            <span aria-hidden className="hidden sm:inline">·</span>
            <span>Rubro: Compras generales</span>
            {center?.name && <><span aria-hidden className="hidden sm:inline">·</span><span>Centro: <span className="font-semibold text-foreground">{center.name}</span></span></>}
          </span>
        }
      />
      {feedbackMessage(feedback.error) && <div className="-mt-4 mb-6"><FormError>{feedbackMessage(feedback.error)}</FormError></div>}

      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <MetricCard icon={Package} value={(lines ?? []).length} label="Productos solicitados" />
        <MetricCard icon={FileText} value={requestedUnits} label="Unidades solicitadas" />
        <MetricCard icon={Truck} value={deliveredUnits} label="Unidades entregadas" />
        <MetricCard icon={Clock} value={pendingUnits} label="Unidades pendientes" tone="warning" />
      </div>
      <div className="mb-6">
        <DeliveryProgress requested={requestedUnits} delivered={deliveredUnits} pending={pendingUnits} />
      </div>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Productos</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="hidden sm:block">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Producto</TableHead>
                <TableHead className="text-right">Solicitado</TableHead>
                <TableHead className="text-right">Entregado</TableHead>
                <TableHead className="text-right">Pendiente</TableHead>
                <TableHead>Estado</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(lines ?? []).map((line) => {
                const delivered = deliveredByLine.get(line.id) ?? 0
                const pending = freeLinePending(line.requested_quantity, delivered)
                const label = pending === 0 ? 'Entregado' : delivered > 0 ? 'Entrega parcial' : closed ? 'Cerrado' : 'Pendiente'
                return (
                  <TableRow key={line.id}>
                    <TableCell className="font-medium">{line.description}</TableCell>
                    <TableCell className="text-right tabular-nums">{line.requested_quantity ?? 1}</TableCell>
                    <TableCell className="text-right tabular-nums">{delivered}</TableCell>
                    <TableCell className="text-right tabular-nums">{closed && pending > 0 ? 0 : pending}</TableCell>
                    <TableCell>{label}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          </div>
          <ul className="flex flex-col gap-3 sm:hidden">
            {(lines ?? []).map((line) => {
              const delivered = deliveredByLine.get(line.id) ?? 0
              const pending = freeLinePending(line.requested_quantity, delivered)
              const label = pending === 0 ? 'Entregado' : delivered > 0 ? 'Entrega parcial' : closed ? 'Cerrado' : 'Pendiente'
              return (
                <li key={line.id} className="rounded-lg border border-border p-3">
                  <p className="text-sm font-semibold text-foreground">{line.description}</p>
                  <p className="mt-2 text-sm text-foreground-secondary">Solicitado {line.requested_quantity ?? 1} · Entregado {delivered} · Pendiente {closed && pending > 0 ? 0 : pending}</p>
                  <p className="mt-1 text-xs text-foreground-secondary">{label}</p>
                </li>
              )
            })}
          </ul>
        </CardContent>
      </Card>

      {canDeliver && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Registrar entrega</CardTitle>
            <CardDescription>Escribí cuánto entregás de cada producto (hasta lo pendiente).</CardDescription>
          </CardHeader>
          <CardContent>
            <form action={registerAction} className="flex flex-col gap-4">
              {pendingLines.map((line) => {
                const pending = freeLinePending(line.requested_quantity, deliveredByLine.get(line.id) ?? 0)
                return (
                  <div key={line.id} className="flex flex-col gap-2">
                    <Label htmlFor={`qty-${line.id}`}>{line.description} (pendiente: {pending})</Label>
                    <Input id={`qty-${line.id}`} name={`qty:${line.id}`} type="number" inputMode="decimal" min={0.01} max={pending} step="0.01" />
                  </div>
                )
              })}
              <div className="flex flex-col gap-2">
                <Label htmlFor="delivery-comment">Comentario (opcional)</Label>
                <Input id="delivery-comment" name="comment" maxLength={FREE_REQUEST_COMMENT_MAX_LENGTH} />
              </div>
              <div><Button type="submit" className="w-full sm:w-auto">Registrar entrega</Button></div>
            </form>
          </CardContent>
        </Card>
      )}

      {(deliveries ?? []).length > 0 ? (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Entregas</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            {(deliveries ?? []).map((delivery) => {
              const deliveryLines = (delivery.lines ?? []) as DeliveryLine[]
              const hasReceipts = deliveryLines.some((line) => one(line.receipt))
              const voided = delivery.voided_at !== null
              const deliveryNotes = notes.filter((note) => note.deliveryId === delivery.id)
              return (
                <div key={delivery.id} className="flex flex-col gap-3 border-b border-border pb-4 last:border-b-0">
                  <p className="text-sm font-semibold text-foreground">
                    Remito {formatDeliveryNumber(delivery.delivery_number)} · entrega del {formatDateTime(delivery.delivered_at)} {voided && <span className="text-foreground-secondary">(anulada: {delivery.void_reason})</span>}
                  </p>
                  {isAdmin && (
                    <Link href={`/remitos/${delivery.id}`} target="_blank" className={buttonVariants({ variant: 'secondary', size: 'sm', className: 'w-fit' })}>Imprimir remito</Link>
                  )}
                  {delivery.comment && <p className="text-sm text-foreground-secondary">{delivery.comment}</p>}
                  <ul className="text-sm">
                    {deliveryLines.map((line) => {
                      const item = (lines ?? []).find((candidate) => candidate.id === line.free_request_line_id)
                      const receipt = one(line.receipt)
                      return (
                        <li key={line.id}>
                          {item?.description}: {line.delivered_quantity}
                          {receipt && <> · recibido {receipt.received_quantity ?? 'confirmado'}{receipt.difference_reason ? ` (diferencia: ${receipt.difference_reason})` : ''}</>}
                        </li>
                      )
                    })}
                  </ul>

                  {deliveryNotes.length > 0 && <SignedNoteThumbnails notes={deliveryNotes} />}
                  {isAdmin && !voided && (
                    <div className="flex flex-col gap-2">
                      <p className="text-xs text-foreground-secondary">Remito firmado de esta entrega</p>
                      <FreeSignedNoteForm freeRequestId={id.data} deliveryId={delivery.id} />
                    </div>
                  )}

                  {isAdmin && !voided && !hasReceipts && !closed && (
                    <form action={voidFreeDelivery.bind(null, id.data, delivery.id)} className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <div className="flex flex-1 flex-col gap-2">
                        <Label htmlFor={`void-${delivery.id}`}>Motivo de la anulación</Label>
                        <Input id={`void-${delivery.id}`} name="reason" required maxLength={500} />
                      </div>
                      <Button type="submit" variant="secondary" className="w-full sm:w-auto">Anular entrega</Button>
                    </form>
                  )}
                  {isOwnCoordinator && confirmable.some((candidate) => candidate.id === delivery.id) && (
                    <form action={confirmFreeDelivery.bind(null, id.data, delivery.id)} className="flex flex-col gap-4 rounded-lg border border-border p-4">
                      <p className="text-sm font-semibold">Confirmar recepción</p>
                      {deliveryLines.filter((line) => !one(line.receipt)).map((line) => {
                        const item = (lines ?? []).find((candidate) => candidate.id === line.free_request_line_id)
                        return (
                          <div key={line.id} className="flex flex-col gap-2 border-b border-border pb-3 last:border-b-0">
                            <input type="hidden" name={`line:${line.id}`} value="1" />
                            <p className="text-sm">{item?.description} <span className="text-foreground-secondary">(entregado: {line.delivered_quantity})</span></p>
                            <div className="grid gap-3 sm:grid-cols-2">
                              <div className="flex flex-col gap-1.5">
                                <Label htmlFor={`received-${line.id}`}>Cantidad recibida</Label>
                                <Input id={`received-${line.id}`} name={`received:${line.id}`} type="number" inputMode="decimal" min={0} max={line.delivered_quantity} step="0.01" defaultValue={line.delivered_quantity} />
                              </div>
                              <div className="flex flex-col gap-1.5">
                                <Label htmlFor={`reason-${line.id}`}>Motivo si no llegó todo</Label>
                                <Input id={`reason-${line.id}`} name={`reason:${line.id}`} maxLength={500} />
                              </div>
                            </div>
                          </div>
                        )
                      })}
                      <Button type="submit" className="w-full sm:w-auto">Confirmar recepción</Button>
                    </form>
                  )}
                </div>
              )
            })}
          </CardContent>
        </Card>
      ) : (
        <EmptyState title="Todavía no hay entregas">{closed ? 'La solicitud está cerrada.' : 'Cuando el administrador registre una entrega, va a aparecer acá.'}</EmptyState>
      )}

      {canClose && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Cerrar solicitud</CardTitle>
            <CardDescription>Lo pendiente queda cerrado con el motivo que escribas. No se puede deshacer.</CardDescription>
          </CardHeader>
          <CardContent>
            <form action={closeAction} className="flex flex-col gap-4 sm:flex-row sm:items-end">
              <div className="flex flex-1 flex-col gap-2">
                <Label htmlFor="close-reason">Motivo</Label>
                <Input id="close-reason" name="reason" required maxLength={500} />
              </div>
              <Button type="submit" variant="secondary" className="w-full sm:w-auto">Cerrar solicitud</Button>
            </form>
          </CardContent>
        </Card>
      )}

      {closed && request.close_reason && <p className="mb-6 text-sm text-foreground-secondary">Cerrada: {request.close_reason}</p>}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Historial</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="flex flex-col gap-3 text-sm">
            {sortFreeTimeline(timeline).map((event, index) => (
              <li key={`${event.at}-${index}`} className="flex flex-col">
                <span className="text-xs text-foreground-secondary">{formatDateTime(event.at)}{event.actor ? ` · ${event.actor}` : ''}</span>
                <span>{event.text}</span>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Observaciones</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {request.comment
            ? <p className="text-sm leading-5 whitespace-pre-wrap text-foreground">{request.comment}</p>
            : <p className="text-sm leading-5 text-foreground-secondary">Sin observaciones.</p>}
          {(observations ?? []).map((observation) => (
            <p key={observation.id} className="text-sm">
              <span className="text-foreground-secondary">{formatDateTime(observation.created_at)}{who(observation.author_id) ? ` · ${who(observation.author_id)}` : ''}: </span>
              {observation.body}
            </p>
          ))}
          {canObserve && (
            <form action={observeAction} className="flex flex-col gap-3">
              <Label htmlFor="observation">Nueva observación</Label>
              <Textarea id="observation" name="text" required rows={3} maxLength={500} />
              <div><Button type="submit" variant="secondary" className="w-full sm:w-auto">Agregar observación</Button></div>
            </form>
          )}
        </CardContent>
      </Card>
    </>
  )
}
