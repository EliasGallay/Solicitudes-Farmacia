import Link from 'next/link'
import { redirect } from 'next/navigation'
import { PackageCheck } from 'lucide-react'
import { BackButton } from '@/components/back-button'
import { ConfirmSubmit } from '@/components/confirm-submit'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { FormError } from '@/components/form-feedback'
import { PageHeader } from '@/components/page-header'
import { ClosePendingItems } from '@/components/requests/close-items-picker'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { closeFreeLines, confirmFreeDelivery, registerFreeDelivery } from '@/app/free-request-actions'
import { feedbackMessage } from '@/lib/feedback'
import { freeLinePending, FREE_REQUEST_COMMENT_MAX_LENGTH } from '@/lib/free-requests'
import { formatDateTime, formatDeliveryNumber, formatRequestNumber } from '@/lib/requests'
import { requireRole, requireSession } from '@/lib/session'

// Páginas de pedido libre para /solicitudes/[id]/entregar, /cerrar y /recibir. Las rutas de catálogo
// las llaman cuando el id es de un pedido libre, igual que el detalle (FreeRequestDetailView).

type Supabase = Awaited<ReturnType<typeof requireSession>>['supabase']
type Receipt = { id: string; received_quantity: number | null; resolution: string | null } | { id: string; received_quantity: number | null; resolution: string | null }[] | null
type DeliveryLine = { id: string; free_request_line_id: string; delivered_quantity: number; receipt: Receipt }
type Delivery = { id: string; delivery_number: number; delivered_at: string; voided_at: string | null; lines: DeliveryLine[] | null }

// PostgREST devuelve la relación 1 a 1 como objeto o como arreglo según el caso.
const one = <T,>(value: T | T[] | null | undefined): T | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null))

// Pedido con cada línea y su pendiente (lo cerrado, o todo el pedido cerrado, no cuenta como pendiente).
async function loadFreeRequest(supabase: Supabase, id: string) {
  const [{ data: request }, { data: lines }, { data: deliveries }] = await Promise.all([
    supabase.from('free_requests').select('id, request_number, health_center_id, closed_at').eq('id', id).maybeSingle(),
    supabase.from('free_request_lines').select('id, description, requested_quantity, closed_at').eq('free_request_id', id).order('position'),
    supabase
      .from('free_request_deliveries')
      .select('id, delivery_number, delivered_at, voided_at, lines:free_request_delivery_lines(id, free_request_line_id, delivered_quantity, receipt:free_request_line_receipts(id, received_quantity, resolution))')
      .eq('free_request_id', id)
      .order('delivered_at'),
  ])

  // Entregado por línea (entregas activas) y lo que volvió al pendiente por diferencias resueltas con «reenviar».
  const delivered = new Map<string, number>()
  const returned = new Map<string, number>()
  for (const delivery of (deliveries ?? []) as Delivery[]) {
    if (delivery.voided_at) continue
    for (const line of delivery.lines ?? []) {
      delivered.set(line.free_request_line_id, (delivered.get(line.free_request_line_id) ?? 0) + Number(line.delivered_quantity))
      const receipt = one(line.receipt)
      if (receipt?.resolution === 'reenviar' && receipt.received_quantity !== null) {
        returned.set(line.free_request_line_id, (returned.get(line.free_request_line_id) ?? 0) + Number(line.delivered_quantity) - Number(receipt.received_quantity))
      }
    }
  }

  const rows = (lines ?? []).map((line) => {
    const isClosed = Boolean(request?.closed_at) || line.closed_at !== null
    const done = (delivered.get(line.id) ?? 0) - (returned.get(line.id) ?? 0)
    const pending = freeLinePending(line.requested_quantity, done)
    return { id: line.id, description: line.description, requested: line.requested_quantity ?? 1, delivered: done, pending: isClosed ? 0 : pending }
  })

  return { request, rows, deliveries: (deliveries ?? []) as Delivery[] }
}

function BackToRequest({ href, title }: { href: string; title: string }) {
  return (
    <>
      <BackButton fallback={href} />
      <Card><ErrorState title={title} /></Card>
    </>
  )
}

// Registrar entrega (admin): una cantidad por producto, hasta lo pendiente.
export async function FreeDeliveryPage({ id }: { id: string }) {
  const { supabase } = await requireRole('admin')
  const detailHref = `/solicitudes/${id}`
  const { request, rows } = await loadFreeRequest(supabase, id)
  if (!request) return <BackToRequest href={detailHref} title="No pudimos cargar la solicitud" />

  const open = rows.filter((row) => row.pending > 0)
  return (
    <>
      <BackButton fallback={detailHref} />
      <PageHeader
        title="Registrar entrega"
        description={<>Solicitud <Link href={detailHref} className="font-semibold text-primary-600 hover:underline">{formatRequestNumber(request.request_number)}</Link>. Al confirmar se genera el remito.</>}
      />
      <Card>
        {open.length === 0 ? (
          <EmptyState icon={PackageCheck} title="No hay nada pendiente de entregar" action={<Link href={detailHref} className={buttonVariants({ variant: 'secondary' })}>Volver a la solicitud</Link>}>
            Todos los productos se entregaron o se cerraron.
          </EmptyState>
        ) : (
          <CardContent className="pt-5">
            <form action={registerFreeDelivery.bind(null, id)} className="flex flex-col gap-5">
              {open.map((row) => (
                <div key={row.id} className="flex flex-col gap-2">
                  <Label htmlFor={`qty-${row.id}`}>{row.description} <span className="font-normal text-foreground-secondary">(pendiente: {row.pending})</span></Label>
                  <Input id={`qty-${row.id}`} name={`qty:${row.id}`} type="number" inputMode="decimal" min={0.01} max={row.pending} step="0.01" className="sm:max-w-xs" />
                </div>
              ))}
              <div className="flex flex-col gap-2">
                <Label htmlFor="delivery-comment">Comentario <span className="font-normal text-foreground-secondary">(opcional)</span></Label>
                <Input id="delivery-comment" name="comment" maxLength={FREE_REQUEST_COMMENT_MAX_LENGTH} />
              </div>
              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <Link href={detailHref} className={buttonVariants({ variant: 'secondary' })}>Cancelar</Link>
                <ConfirmSubmit title="Registrar entrega" description="Se genera el remito con las cantidades cargadas. Si hace falta corregirlas, hay que anular la entrega." confirmLabel="Registrar entrega">
                  Registrar entrega
                </ConfirmSubmit>
              </div>
            </form>
          </CardContent>
        )}
      </Card>
    </>
  )
}

// Cerrar pendiente (admin): marcás productos y lo pendiente de esos queda cerrado con un motivo.
export async function FreeClosePage({ id, error }: { id: string; error?: string }) {
  const { supabase } = await requireRole('admin')
  const detailHref = `/solicitudes/${id}`
  const { request, rows } = await loadFreeRequest(supabase, id)
  if (!request) return <BackToRequest href={detailHref} title="No pudimos cargar la solicitud" />

  const open = rows.filter((row) => row.pending > 0)
  return (
    <>
      <BackButton fallback={detailHref} />
      <PageHeader
        title="Cerrar pendiente"
        description={<>Solicitud <Link href={detailHref} className="font-semibold text-primary-600 hover:underline">{formatRequestNumber(request.request_number)}</Link>. Lo cerrado <span className="font-semibold text-foreground">no se va a entregar</span> y deja de figurar como pendiente.</>}
      />
      {error && <div className="-mt-4 mb-6"><FormError>{feedbackMessage(error)}</FormError></div>}

      {open.length === 0 ? (
        <Card><EmptyState icon={PackageCheck} title="No hay nada pendiente" action={<Link href={detailHref} className={buttonVariants({ variant: 'secondary' })}>Volver a la solicitud</Link>}>Todos los productos se entregaron o se cerraron.</EmptyState></Card>
      ) : (
        <form action={closeFreeLines.bind(null, id)}>
          <Card>
            <CardHeader>
              <CardTitle>Productos</CardTitle>
              <CardDescription>Se cierra todo lo pendiente de los productos marcados. Lo ya entregado no cambia.</CardDescription>
            </CardHeader>
            <CardContent>
              <ClosePendingItems items={open.map((row) => ({ id: row.id, name: row.description, presentation: '', requested: row.requested, delivered: row.delivered, pending: row.pending }))} />
            </CardContent>
          </Card>

          <Card className="mt-6">
            <CardHeader><CardTitle>Motivo</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-2">
              <Label htmlFor="cierre-motivo">Motivo</Label>
              <Textarea id="cierre-motivo" name="reason" required maxLength={500} placeholder="Se muestra en el historial de la solicitud, también al solicitante." />
            </CardContent>
          </Card>

          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Link href={detailHref} className={buttonVariants({ variant: 'secondary' })}>Cancelar</Link>
            <ConfirmSubmit variant="destructive" title="Cerrar pendiente" description="Lo pendiente de los productos marcados deja de figurar en la solicitud y ya no se va a entregar. El motivo queda en el historial.">Cerrar pendiente</ConfirmSubmit>
          </div>
        </form>
      )}
    </>
  )
}

// Confirmar recepción (coordinador del centro): una tarjeta por remito con lo que todavía no confirmó.
export async function FreeReceiptPage({ id }: { id: string }) {
  const { supabase, role, healthCenterId } = await requireSession()
  const detailHref = `/solicitudes/${id}`
  if (role !== 'coordinator') redirect(detailHref)

  const { request, rows, deliveries } = await loadFreeRequest(supabase, id)
  if (!request || request.health_center_id !== healthCenterId) return <BackToRequest href={detailHref} title="No encontramos la solicitud" />

  const names = new Map(rows.map((row) => [row.id, row.description] as const))
  const awaiting = deliveries.filter((delivery) => !delivery.voided_at && (delivery.lines ?? []).some((line) => !one(line.receipt)))

  return (
    <>
      <BackButton fallback={detailHref} />
      <PageHeader
        title="Confirmar recepción"
        description={<>Solicitud <Link href={detailHref} className="font-semibold text-primary-600 hover:underline">{formatRequestNumber(request.request_number)}</Link>. Confirmá cuánto llegó de cada producto y, si faltó algo, el motivo.</>}
      />
      {awaiting.length === 0 ? (
        <Card><EmptyState icon={PackageCheck} title="No hay recepciones por confirmar" action={<Link href={detailHref} className={buttonVariants({ variant: 'secondary' })}>Volver a la solicitud</Link>}>Todas las entregas ya están confirmadas.</EmptyState></Card>
      ) : (
        <div className="flex flex-col gap-6">
          {awaiting.map((delivery) => (
            <Card key={delivery.id}>
              <CardHeader>
                <CardTitle>Remito {formatDeliveryNumber(delivery.delivery_number)}</CardTitle>
                <CardDescription>Entrega del {formatDateTime(delivery.delivered_at)}</CardDescription>
              </CardHeader>
              <CardContent>
                <form action={confirmFreeDelivery.bind(null, id, delivery.id)} className="flex flex-col gap-4">
                  {(delivery.lines ?? []).filter((line) => !one(line.receipt)).map((line) => (
                    <div key={line.id} className="flex flex-col gap-2 border-b border-border pb-3 last:border-b-0">
                      <input type="hidden" name={`line:${line.id}`} value="1" />
                      <p className="text-sm">{names.get(line.free_request_line_id)} <span className="text-foreground-secondary">(entregado: {line.delivered_quantity})</span></p>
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
                  ))}
                  <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                    <ConfirmSubmit title="Confirmar recepción" description="Se guarda lo que llegó. Después no se puede cambiar desde acá." confirmLabel="Confirmar recepción">Confirmar recepción</ConfirmSubmit>
                  </div>
                </form>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </>
  )
}
