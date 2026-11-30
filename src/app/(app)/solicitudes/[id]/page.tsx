import { FreeRequestDetailView } from '@/components/free-requests/free-request-detail'
import { isCenterRole } from '@/lib/users'
import { Suspense } from 'react'
import { ListPending } from '@/components/list-transition'
import Link from 'next/link'
import { Ban, CircleUser, Clock, FileQuestion, FileText, GitMerge, Package, PackageCheck, PackageX, Pencil, Printer, TriangleAlert, Truck } from 'lucide-react'
import { z } from 'zod'
import { cancelRequest } from '@/app/request-management-actions'
import { BackButton } from '@/components/back-button'
import { CenterBadge } from '@/components/center-badge'
import { ConfirmSubmit } from '@/components/confirm-submit'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { FormError } from '@/components/form-feedback'
import { ListFooter } from '@/components/list-footer'
import { MetricCard } from '@/components/metric-card'
import { RequestDetailSkeleton } from '@/components/page-skeletons'
import { PageHeader } from '@/components/page-header'
import { StatusBadge } from '@/components/status-badge'
import { DeliveryProgress } from '@/components/requests/delivery-progress'
import { PurchaseRequirementCard, type PurchaseRequirement } from '@/components/requests/purchase-requirement'
import { RequestMergesCard, type RequestMerge } from '@/components/requests/request-merges'
import { ReceiptDifferences, RequestHistory, UNKNOWN_ACTOR, type ClosureEvent, type CommentEvent, type DeliverySummary, type EditEvent, type OpenDifference, type ReceiptEvent, type ResolutionEvent } from '@/components/requests/request-activity'
import { RequestProductFilters } from '@/components/requests/request-product-filters'
import { RequestProductsTable } from '@/components/requests/request-products-table'
import { RequestsTableSkeleton } from '@/components/requests/requests-table'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { applySearch, listHref, pageParamSchema, pageRange, pageSizeParam, pageSizeParamSchema, searchParamSchema, searchTerms } from '@/lib/filters'
import { areaName, getAreas } from '@/lib/areas'
import { centerTone, getCenters } from '@/lib/centers'
import { feedbackMessage } from '@/lib/feedback'
import type { ClosureReason, ReceiptResolution } from '@/lib/request-management'
import { formatDateTime, formatDeliveryNumber, formatRequestNumber, relationOne, summarizeItems, type ItemQuantitiesRow } from '@/lib/requests'
import { productTypeLabel, type ProductTypeRelation } from '@/lib/product-types'
import type { RequestStatus } from '@/lib/request-status'
import { requireSession } from '@/lib/session'
import { getSignedNotes } from '@/lib/signed-notes'

const productFiltersSchema = z.object({
  buscar: searchParamSchema,
  pendiente: z.enum(['con', 'sin']).optional().catch(undefined),
  page: pageParamSchema,
  por_pagina: pageSizeParamSchema,
})
type ProductFilters = z.infer<typeof productFiltersSchema>

// Error de una operación de gestión (?error=) y remito recién creado (?remito=). Los éxitos (?success=)
// los muestra SuccessToast.
const feedbackSchema = z.object({
  error: z.string().optional(),
  remito: z.string().uuid().optional().catch(undefined),
})
type Feedback = z.infer<typeof feedbackSchema>

export default async function RequestDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase } = await requireSession()
  const id = z.string().uuid().safeParse((await params).id)
  const query = await searchParams
  const filters = productFiltersSchema.parse(query)
  const feedback = feedbackSchema.parse(query)

  // Pedido de compra general: misma pantalla de solicitudes, con su propio detalle (src/components/free-requests).
  if (id.success) {
    const { data: freeRequest } = await supabase.from('free_requests').select('id').eq('id', id.data).maybeSingle()
    if (freeRequest) return <FreeRequestDetailView id={id.data} feedback={query} />
  }

  return (
    <>
      <BackButton fallback="/solicitudes" />
      {id.success
        ? <Suspense fallback={<RequestDetailSkeleton />}><RequestDetail id={id.data} filters={filters} feedback={feedback} /></Suspense>
        : <NotFound />}
    </>
  )
}

function NotFound() {
  return (
    <Card>
      <EmptyState icon={FileQuestion} title="No encontramos la solicitud" action={<Link href="/solicitudes" className={buttonVariants({ variant: 'secondary' })}>Volver a solicitudes</Link>}>
        Puede que no exista o que no pertenezca a tu centro.
      </EmptyState>
    </Card>
  )
}

async function RequestDetail({ id, filters, feedback }: { id: string; filters: ProductFilters; feedback: Feedback }) {
  const { supabase, role, userId } = await requireSession()
  const isAdmin = role === 'admin'
  // Compras: solo lectura de solicitudes con requerimiento de compra, más comentarios (RLS).
  const purchasing = role === 'purchasing'
  const [areas, centers, { data, error }, { data: deliveryRows, error: deliveriesError }, { data: closureRows, error: closuresError }, { data: receiptRows, error: receiptsError }, { data: editRows, error: editsError }, { data: actorRows }, signedNotes, { data: commentRows, error: commentsError }] = await Promise.all([
    getAreas().then((result) => result ?? []),
    // El centro se muestra al admin y a Compras: el solicitante ve únicamente las de su centro.
    isAdmin || purchasing ? getCenters().then((result) => result ?? []) : null,
    supabase.from('requests').select('id, area, health_center_id, request_number, created_at, created_by, request_status, observations, purchase_requirement_number, purchase_requirement_at, purchase_requirement_by, request_items(requested_quantity, delivered_quantity, pending_quantity, closed_quantity)').eq('id', id).maybeSingle(),
    supabase.from('deliveries').select('id, delivery_number, created_at, created_by, note, voided_at, voided_by, void_reason, delivery_items(id, current_quantity, request_item:request_items(product:products(name)))').eq('request_id', id).order('created_at'),
    supabase.from('request_item_closures').select('id, quantity, reason, detail, created_at, created_by, voided_at, voided_by, void_reason, request_item:request_items(product:products(name))').eq('request_id', id).order('created_at'),
    // Recepciones del centro, línea por línea (supabase/migrations/202610040001_delivery_receipts.sql).
    supabase.from('delivery_item_receipts').select('id, delivery_item_id, delivered_quantity, received_quantity, comment, wrong_product, created_by, created_at, resolution, resolution_note, resolved_by, resolved_at, signed_note_id').eq('request_id', id).order('created_at'),
    // Correcciones del admin (supabase/migrations/202610230001_request_edits.sql).
    supabase.from('request_item_edits').select('previous_quantity, new_quantity, reason, created_at, created_by, request_item:request_items(product:products(name))').eq('request_id', id).order('created_at'),
    // Nombres de todos los que actuaron sobre la solicitud. Por RLS de profiles el solicitante solo lee
    // su propio perfil; esta RPC le devuelve solo el nombre de sus compañeros y del admin
    // (supabase/migrations/202610030001_request_actor_names.sql).
    supabase.rpc('request_actor_names', { target_request_id: id }),
    // Remitos firmados que adjuntó el admin (supabase/migrations/202610230002_signed_delivery_notes.sql).
    getSignedNotes(supabase, { requestId: id }),
    // Comentarios del admin y de Compras (supabase/migrations/202611110002_purchasing_access.sql).
    supabase.from('request_comments').select('body, created_by, created_at').eq('request_id', id).order('created_at'),
  ])
  // Unificaciones como origen y como destino (supabase/migrations/202611180002_unified_requests.sql).
  const mergeSelect = 'source_request_id, target_request_id, reason, created_at, source:requests!source_request_id(request_number), target:requests!target_request_id(request_number)'
  const [{ data: mergesAsSource, error: mergesSourceError }, { data: mergesAsTarget, error: mergesTargetError }] = await Promise.all([
    supabase.from('request_merges').select(mergeSelect).eq('source_request_id', id),
    supabase.from('request_merges').select(mergeSelect).eq('target_request_id', id),
  ])
  // Entregas, cierres y recepciones definen acciones y avisos: si alguna falla no se muestra un
  // estado parcial (p. ej. todo como "sin confirmar").
  if (error || deliveriesError || closuresError || receiptsError || mergesSourceError || mergesTargetError) {
    console.error('Error al cargar la solicitud', error ?? deliveriesError ?? closuresError ?? receiptsError ?? mergesSourceError ?? mergesTargetError)
    return <Card><ErrorState title="No pudimos cargar la solicitud" /></Card>
  }
  if (!data) return <NotFound />

  const names = new Map(((actorRows ?? []) as { user_id: string; full_name: string }[]).map((actor) => [actor.user_id, actor.full_name]))
  const actorName = (actorId: string | null) => (actorId && names.get(actorId)) || UNKNOWN_ACTOR

  const summary = summarizeItems((data.request_items ?? []) as ItemQuantitiesRow[])
  const status = data.request_status as RequestStatus
  type MergeRow = { source_request_id: string; target_request_id: string; reason: string; created_at: string; source: { request_number: number } | { request_number: number }[] | null; target: { request_number: number } | { request_number: number }[] | null }
  const merges: RequestMerge[] = [...((mergesAsSource ?? []) as MergeRow[]), ...((mergesAsTarget ?? []) as MergeRow[])].map((row) => ({
    sourceId: row.source_request_id,
    sourceNumber: relationOne(row.source)?.request_number ?? 0,
    targetId: row.target_request_id,
    targetNumber: relationOne(row.target)?.request_number ?? 0,
    reason: row.reason,
    createdAt: row.created_at,
  }))

  const createdAt = data.created_at as string
  const createdBy = data.created_by as string
  const creatorName = names.get(createdBy)
  const centerId = data.health_center_id as string
  const purchaseRequirement: PurchaseRequirement | null = data.purchase_requirement_number
    ? { number: data.purchase_requirement_number as string, at: data.purchase_requirement_at as string, by: actorName(data.purchase_requirement_by as string | null) }
    : null
  const center = centers && { name: centers.find((option) => option.id === centerId)?.name ?? 'Centro no disponible', tone: centerTone(centers, centerId) }

  type ProductName = { name: string } | { name: string }[] | null
  type LineRow = { id: string; current_quantity: number; request_item: { product: ProductName } | { product: ProductName }[] | null }
  const receiptsList = (receiptRows ?? []) as { id: string; delivery_item_id: string; delivered_quantity: number; received_quantity: number; comment: string | null; wrong_product: boolean; created_by: string; created_at: string; resolution: ReceiptResolution | null; resolution_note: string | null; resolved_by: string | null; resolved_at: string | null; signed_note_id: string | null }[]
  const confirmedLines = new Set(receiptsList.map((receipt) => receipt.delivery_item_id))

  // Líneas entregadas, con su producto y remito, para describir recepciones y diferencias.
  const lineInfo = new Map<string, { name: string; deliveryNumber: number; active: boolean }>()
  const deliveries: DeliverySummary[] = (deliveryRows ?? []).map((row) => {
    const lines = (row.delivery_items ?? []) as LineRow[]
    for (const line of lines) {
      const name = relationOne(relationOne(line.request_item)?.product ?? null)?.name ?? 'Producto no disponible'
      lineInfo.set(line.id, { name, deliveryNumber: row.delivery_number as number, active: !row.voided_at })
    }
    return {
      id: row.id as string,
      number: row.delivery_number as number,
      createdAt: row.created_at as string,
      createdBy: actorName(row.created_by as string),
      units: lines.reduce((total, line) => total + line.current_quantity, 0),
      products: lines.length,
      note: row.note as string | null,
      voidedAt: row.voided_at as string | null,
      voidedBy: row.voided_at ? actorName(row.voided_by as string | null) : null,
      voidReason: row.void_reason as string | null,
      confirmed: lines.some((line) => confirmedLines.has(line.id)),
      unconfirmed: lines.some((line) => !confirmedLines.has(line.id)),
      signedNotes: signedNotes.filter((note) => note.deliveryId === row.id),
    }
  })
  // Líneas de entregas activas que el centro todavía no confirmó.
  const unconfirmedLines = [...lineInfo.entries()].filter(([lineId, info]) => info.active && !confirmedLines.has(lineId)).length

  // Una confirmación inserta una fila por línea con la misma fecha y autor: se agrupan.
  const receiptEvents = new Map<string, ReceiptEvent>()
  const resolutions: ResolutionEvent[] = []
  const openDifferences: OpenDifference[] = []
  for (const receipt of receiptsList) {
    const info = lineInfo.get(receipt.delivery_item_id)
    const name = info?.name ?? 'Producto no disponible'
    const key = `${receipt.created_at}|${receipt.created_by}`
    const event = receiptEvents.get(key) ?? { at: receipt.created_at, by: actorName(receipt.created_by), signed: Boolean(receipt.signed_note_id), lines: [] }
    event.lines.push({ name, delivered: receipt.delivered_quantity, received: receipt.received_quantity, comment: receipt.comment, wrongProduct: receipt.wrong_product })
    receiptEvents.set(key, event)

    if (receipt.resolution && receipt.resolved_at) {
      resolutions.push({ at: receipt.resolved_at, by: actorName(receipt.resolved_by), resolution: receipt.resolution, note: receipt.resolution_note, name, missing: receipt.delivered_quantity - receipt.received_quantity, wrongProduct: receipt.wrong_product })
    } else if (receipt.received_quantity < receipt.delivered_quantity && info?.active) {
      openDifferences.push({ receiptId: receipt.id, name, deliveryNumber: info.deliveryNumber, delivered: receipt.delivered_quantity, received: receipt.received_quantity, comment: receipt.comment, wrongProduct: receipt.wrong_product, by: actorName(receipt.created_by), at: receipt.created_at })
    }
  }

  // Una corrección inserta una fila por producto con la misma fecha y autor: se agrupan. Solo informan
  // (no definen acciones): si no se pueden leer, el historial se muestra sin ellas.
  if (editsError) console.error('Error al cargar las correcciones de la solicitud', editsError)
  const edits = new Map<string, EditEvent>()
  for (const row of editRows ?? []) {
    const key = `${row.created_at}|${row.created_by}`
    const productName = relationOne(relationOne(row.request_item as { product: ProductName } | { product: ProductName }[] | null)?.product ?? null)?.name ?? 'Producto no disponible'
    const event = edits.get(key) ?? { at: row.created_at as string, by: actorName(row.created_by as string), reason: row.reason as string, products: [] }
    event.products.push({ name: productName, previous: row.previous_quantity as number | null, quantity: row.new_quantity as number })
    edits.set(key, event)
  }

  // Los comentarios solo informan: si no se pueden leer, el historial se muestra sin ellos.
  if (commentsError) console.error('Error al cargar los comentarios de la solicitud', commentsError)
  const comments: CommentEvent[] = (commentRows ?? []).map((row) => ({ at: row.created_at as string, by: actorName(row.created_by as string), body: row.body as string }))

  // Una operación de cierre inserta una fila por producto con la misma fecha y motivo: se agrupan.
  // Se anula entera (void_closures), así que la anulación se toma de cualquiera de sus filas.
  // Los cierres 'no_recibido' ya se muestran como resolución de la diferencia.
  const closures = new Map<string, ClosureEvent>()
  for (const row of closureRows ?? []) {
    if (row.reason === 'no_recibido') continue
    const key = `${row.created_at}|${row.reason}|${row.created_by}`
    const productName = relationOne(relationOne(row.request_item as { product: { name: string } | { name: string }[] | null } | { product: { name: string } | { name: string }[] | null }[] | null)?.product ?? null)?.name ?? 'Producto no disponible'
    const event = closures.get(key) ?? { ids: [], at: row.created_at as string, by: actorName(row.created_by as string), reason: row.reason as ClosureReason, detail: row.detail as string | null, products: [], voidedAt: row.voided_at as string | null, voidedBy: row.voided_at ? actorName(row.voided_by as string | null) : null, voidReason: row.void_reason as string | null }
    event.ids.push(row.id as string)
    event.products.push({ name: productName, quantity: row.quantity as number })
    closures.set(key, event)
  }

  const newDelivery = feedback.remito ? deliveries.find((delivery) => delivery.id === feedback.remito && !delivery.voidedAt) : undefined
  // El solicitante puede cancelar mientras nada se haya entregado (la base lo vuelve a validar).
  const canCancel = isCenterRole(role) && summary.pending > 0 && summary.delivered === 0
  // Cualquier solicitante del centro confirma lo que llegó (la base lo vuelve a validar).
  const canConfirm = isCenterRole(role) && unconfirmedLines > 0
  // Entrega activa más antigua con líneas sin confirmar, para el acceso del admin.
  const firstUnconfirmed = isAdmin ? deliveries.find((delivery) => !delivery.voidedAt && delivery.unconfirmed) : undefined

  const actionButtons = isAdmin && summary.pending > 0
    ? (
      <div className="flex flex-col gap-2 sm:flex-row">
        <Link href={`/solicitudes/${id}/editar`} className={buttonVariants({ variant: 'secondary' })}><Pencil />Corregir</Link>
        <Link href={`/solicitudes/${id}/cerrar`} className={buttonVariants({ variant: 'secondary' })}><PackageX />Cerrar pendiente</Link>
        {/* Solo sin entregas: lo entregado no se mueve (la base lo vuelve a validar). */}
        {summary.delivered === 0 && <Link href={`/solicitudes/${id}/unificar`} className={buttonVariants({ variant: 'secondary' })}><GitMerge />Unificar</Link>}
        <Link href={`/solicitudes/${id}/entregar`} className={buttonVariants()}><Truck />Registrar entrega</Link>
      </div>
    )
    : canConfirm
      ? <Link data-tour="detail-actions" href={`/solicitudes/${id}/recibir`} className={buttonVariants()}><PackageCheck />Confirmar recepción</Link>
      : canCancel
        ? (
          <form data-tour="detail-actions" action={cancelRequest}>
            <input type="hidden" name="request_id" value={id} />
            <ConfirmSubmit variant="secondary" className="w-full sm:w-auto" tone="destructive" title="Cancelar la solicitud" description="No se va a entregar ningún producto y no se puede deshacer. Si necesitás algo, vas a tener que hacer una solicitud nueva." confirmLabel="Cancelar solicitud">
              <Ban />Cancelar solicitud
            </ConfirmSubmit>
          </form>
        )
        : undefined
  // Hoja de pedido imprimible (/hojas-de-pedido/[id]), para todos los que ven la solicitud.
  const actions = (
    <div className="flex flex-col gap-2 sm:flex-row">
      <Link href={`/hojas-de-pedido/${id}`} target="_blank" className={buttonVariants({ variant: 'secondary' })}><Printer />Imprimir</Link>
      {actionButtons}
    </div>
  )

  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-3">Solicitud {formatRequestNumber(data.request_number as number)}<span data-tour="detail-status" className="flex flex-wrap gap-1"><StatusBadge status={status} purchase={Boolean(purchaseRequirement)} /></span>{center && <CenterBadge name={center.name} tone={center.tone} className="text-sm" />}</span>}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Fecha de solicitud: {formatDateTime(createdAt)}</span>
            {creatorName && (
              <>
                <span aria-hidden>·</span>
                <span className="flex items-center gap-1.5">
                  <CircleUser className="size-4 shrink-0" aria-hidden />
                  Solicitado por:{' '}
                  {/* El admin puede ir a la ficha del usuario. */}
                  {isAdmin
                    ? <Link href={`/usuarios/${createdBy}`} className="font-semibold text-primary-600 hover:text-primary-700 hover:underline">{creatorName}</Link>
                    : <span className="font-semibold text-foreground">{creatorName}{createdBy === userId && ' (vos)'}</span>}
                </span>
              </>
            )}
            {/* El rubro solo se muestra cuando el usuario ve más de uno. */}
            {areas.length > 1 && <><span aria-hidden>·</span><span>Rubro: {areaName(areas, data.area as string)}</span></>}
            {purchaseRequirement && <><span aria-hidden>·</span><span>Requerimiento de compra: <span className="font-semibold text-foreground tabular-nums">{purchaseRequirement.number}</span></span></>}
          </span>
        }
        actions={actions}
      />

      {feedbackMessage(feedback.error) && <div className="-mt-4 mb-6"><FormError>{feedbackMessage(feedback.error)}</FormError></div>}
      {/* Entrega recién registrada (?remito=): el mensaje sale como toast; acá queda el acceso al remito. */}
      {isAdmin && newDelivery && (
        <Card className="mb-6 flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-3 text-sm">
            <Printer className="size-5 shrink-0 text-primary-600" aria-hidden />
            <span>El remito <span className="font-semibold">{formatDeliveryNumber(newDelivery.number)}</span> está listo para imprimir.</span>
          </p>
          <Link href={`/remitos/${newDelivery.id}`} target="_blank" className={buttonVariants({ variant: 'secondary', size: 'sm', className: 'shrink-0' })}><Printer />Imprimir remito</Link>
        </Card>
      )}

      {canConfirm && (
        <Card className="mb-6 flex flex-col gap-3 border-primary-500 bg-primary-50 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex gap-3 text-sm">
            <PackageCheck className="size-5 shrink-0 text-primary-600" aria-hidden />
            <div>
              <p className="font-semibold">{unconfirmedLines === 1 ? 'Falta confirmar la recepción de 1 producto.' : `Falta confirmar la recepción de ${unconfirmedLines} productos.`}</p>
              <p className="mt-1 text-foreground-secondary">La solicitud se da por recibida cuando se confirma todo lo entregado.</p>
            </div>
          </div>
          <Link href={`/solicitudes/${id}/recibir`} className={buttonVariants({ className: 'shrink-0' })}>Confirmar recepción</Link>
        </Card>
      )}
      {isCenterRole(role) && !canConfirm && openDifferences.length > 0 && (
        <Card className="mb-6 flex gap-3 border-warning bg-warning-muted/40 p-4 text-sm sm:p-5">
          <TriangleAlert className="size-5 shrink-0 text-warning" aria-hidden />
          <p><span className="font-semibold">Se informaron diferencias en {openDifferences.length === 1 ? '1 producto' : `${openDifferences.length} productos`}.</span> La administración las está revisando; la solicitud se dará por recibida cuando se resuelvan.</p>
        </Card>
      )}
      {/* El admin puede confirmar en nombre del centro si tiene el remito firmado. */}
      {isAdmin && firstUnconfirmed && (
        <Card className="mb-6 flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex gap-3 text-sm">
            <PackageCheck className="size-5 shrink-0 text-primary-600" aria-hidden />
            <div>
              <p className="font-semibold">{unconfirmedLines === 1 ? 'El centro todavía no confirmó la recepción de 1 producto.' : `El centro todavía no confirmó la recepción de ${unconfirmedLines} productos.`}</p>
              <p className="mt-1 text-foreground-secondary">Si tenés el remito firmado, subí la foto y confirmá la recepción desde la entrega.</p>
            </div>
          </div>
          <Link href={`/entregas/${firstUnconfirmed.id}/recibir`} className={buttonVariants({ variant: 'secondary', className: 'shrink-0' })}><PackageCheck />Confirmar {formatDeliveryNumber(firstUnconfirmed.number)}</Link>
        </Card>
      )}
      {isAdmin && <ReceiptDifferences requestId={id} differences={openDifferences} />}
      <RequestMergesCard requestId={id} merges={merges} />
      {/* Mientras haya pendiente el admin registra o corrige el requerimiento de compra. */}
      {isAdmin && summary.pending > 0 && <PurchaseRequirementCard requestId={id} requirement={purchaseRequirement} />}

      {/* data-tour: pasos del recorrido de la pantalla (src/lib/tours.ts). */}
      <div data-tour="detail-metrics" className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <MetricCard icon={Package} value={summary.products} label="Productos solicitados" />
        <MetricCard icon={FileText} value={summary.requested} label="Unidades solicitadas" />
        <MetricCard icon={Truck} value={summary.delivered} label="Unidades entregadas" />
        <MetricCard icon={Clock} value={summary.pending} label="Unidades pendientes" tone="warning" />
      </div>

      <div className="mb-6">
        <DeliveryProgress requested={summary.requested} delivered={summary.delivered} pending={summary.pending} />
        {summary.closed > 0 && <p className="mt-2 text-sm text-foreground-secondary">{summary.closed} {summary.closed === 1 ? 'unidad cerrada' : 'unidades cerradas'} sin entregar (ver historial).</p>}
      </div>

      <Card data-tour="detail-products">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 sm:gap-4">
          <CardTitle>Productos</CardTitle>
          <RequestProductFilters buscar={filters.buscar} pendiente={filters.pendiente} />
        </CardHeader>
        <ListPending><Suspense fallback={<CardContent><RequestsTableSkeleton rows={3} /></CardContent>}>
          <RequestProducts requestId={id} filters={filters} />
        </Suspense></ListPending>
      </Card>

      <RequestHistory requestId={id} role={role} createdAt={createdAt} createdBy={actorName(createdBy)} deliveries={deliveries} closures={[...closures.values()]} receipts={[...receiptEvents.values()]} resolutions={resolutions} edits={[...edits.values()]} comments={comments} purchaseRequirement={purchaseRequirement} canComment={isAdmin || purchasing} />

      <Card className="mt-6">
        <CardHeader><CardTitle>Observaciones</CardTitle></CardHeader>
        <CardContent>
          {data.observations
            ? <p className="text-sm leading-5 whitespace-pre-wrap text-foreground">{data.observations as string}</p>
            : <p className="text-sm leading-5 text-foreground-secondary">Sin observaciones.</p>}
        </CardContent>
      </Card>
    </>
  )
}

// Filtra en la base: búsqueda sobre products y pendiente vía columnas computadas
// (supabase/migrations/202609240001_request_item_quantities.sql).
type ProductRow = { name: string; presentation: string; type: ProductTypeRelation }

function productsHref(requestId: string, filters: ProductFilters, page: number) {
  return listHref(`/solicitudes/${requestId}`, { buscar: filters.buscar, pendiente: filters.pendiente, por_pagina: pageSizeParam(filters.por_pagina) }, page)
}

async function RequestProducts({ requestId, filters }: { requestId: string; filters: ProductFilters }) {
  const { supabase } = await requireSession()
  let query = supabase.from('request_items').select(`id, requested_quantity, delivered_quantity, closed_quantity, pending_quantity, item_status, product:products(name, presentation, type:product_types(label))`, { count: 'exact' }).eq('request_id', requestId)
  // Búsqueda sobre item_search_text (producto normalizado): todas las palabras deben coincidir.
  query = applySearch(query, 'item_search_text', await searchTerms(supabase, 'productos', filters.buscar ?? ''))
  if (filters.pendiente === 'con') query = query.gt('pending_quantity', 0)
  if (filters.pendiente === 'sin') query = query.eq('pending_quantity', 0)
  const { data, count, error } = await query.order('id').range(...pageRange(filters.page, filters.por_pagina))
  // PGRST103: la página pedida está fuera de rango; se trata como sin resultados.
  if (error && error.code !== 'PGRST103') return <ErrorState title="No pudimos cargar los productos" />

  const items = (data ?? []).map((item) => {
    const product = relationOne(item.product as ProductRow | ProductRow[] | null)
    return {
      id: item.id as string,
      name: product?.name ?? 'Producto no disponible',
      presentation: product?.presentation ?? '—',
      type: product ? productTypeLabel(product.type) : null,
      requested: item.requested_quantity as number,
      delivered: item.delivered_quantity as number,
      closed: item.closed_quantity as number,
      pending: item.pending_quantity as number,
      status: item.item_status as RequestStatus,
    }
  })
  return (
    <>
      <CardContent><RequestProductsTable items={items} /></CardContent>
      {items.length > 0 && <CardFooter divided><ListFooter page={filters.page} pageSize={filters.por_pagina} shown={items.length} total={count ?? 0} noun="productos" hrefFor={(page) => productsHref(requestId, filters, page)} /></CardFooter>}
    </>
  )
}
