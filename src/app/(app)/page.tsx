import { Suspense } from 'react'
import { ListPending } from '@/components/list-transition'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowRight, Building2, Clock, FileText, Inbox, Package, PackageCheck, Plus, ShoppingCart, TriangleAlert, Truck } from 'lucide-react'
import { AdminMetricsSection } from '@/components/dashboard/admin-metrics-section'
import { PeriodSelect } from '@/components/dashboard/period-select'
import { EmptyState } from '@/components/empty-state'
import { MetricCard } from '@/components/metric-card'
import { ErrorState } from '@/components/error-state'
import { DashboardSkeleton, MetricsSkeleton } from '@/components/page-skeletons'
import { PageHeader } from '@/components/page-header'
import { RequestsTable } from '@/components/requests/requests-table'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { metricPeriodParamSchema, type MetricPeriod } from '@/lib/admin-metrics'
import { areaName, getAreas } from '@/lib/areas'
import { listHref } from '@/lib/filters'
import { INBOX_FILTER, openStatuses, PURCHASE_FILTER, type RequestStatus } from '@/lib/request-status'
import { argentinaDate, formatDate, formatRequestNumber, relationOne, shiftDate, WAIT_WARNING_DAYS } from '@/lib/requests'
import { freeLinePending } from '@/lib/free-requests'
import { greeting } from '@/lib/greeting'
import { requireSession } from '@/lib/session'

const RECENT_LIMIT = 5
const PENDING_LIMIT = 5

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession()
  if (session.role === 'admin') return <AdminPanel period={metricPeriodParamSchema.parse((await searchParams).periodo)} />
  // Compras trabaja solo sobre el listado de solicitudes con requerimiento de compra.
  if (session.role === 'purchasing') redirect('/solicitudes')
  // Solo Movilidad: el inicio de insumos no le sirve.
  if (session.areas.length === 0 && session.fleetAccess) redirect('/movilidad')

  // data-tour: pasos del recorrido de la pantalla (src/lib/tours.ts).
  const newRequest = <Link data-tour="home-new-request" href="/solicitudes/nueva" className={buttonVariants()}><Plus />Nueva solicitud</Link>
  return (
    <>
      <PageHeader
        title={<><span className="font-semibold">{greeting()},</span> <span className="text-primary-600">{session.fullName}</span></>}
        description={session.centerName && (
          <span className="flex items-center gap-2 font-medium">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary-100 text-primary-600"><Building2 className="size-4" aria-hidden /></span>
            {session.centerName}
          </span>
        )}
        actions={newRequest}
      />
      <Suspense fallback={<DashboardSkeleton />}>
        <DashboardContent />
      </Suspense>
    </>
  )
}

async function DashboardContent() {
  const { supabase } = await requireSession()
  // Compras generales también es un rubro de solicitudes (ver Solicitudes).
  const areas = await getAreas(false, false, true) ?? []
  // Filtrado, orden y límite se resuelven en la base. Misma fuente que Solicitudes: incluye compras generales.
  const countByStatus = (status: RequestStatus) => supabase.from('solicitudes_unificadas').select('id', { count: 'exact', head: true }).eq('request_status', status)
  const [recentResult, pendingResult, pendingCount, purchaseCount, partialCount, unconfirmedCount, freeLinesResult, freeDeliveredResult] = await Promise.all([
    supabase.from('solicitudes_unificadas').select('id, area, request_number, created_at, request_status, purchase_requirement_number, receipt_unconfirmed_count, receipt_discrepancy_count, items_count').order('created_at', { ascending: false }).limit(RECENT_LIMIT),
    supabase.from('request_items').select('id, pending_quantity, product:products(name), request:requests(id, request_number, created_at)').gt('pending_quantity', 0).order('request(created_at)', { ascending: false }).limit(PENDING_LIMIT),
    countByStatus('pending'),
    // En compras: también las entregas parciales con requerimiento (cuentan además en parciales).
    supabase.from('solicitudes_unificadas').select('id', { count: 'exact', head: true }).or(PURCHASE_FILTER),
    countByStatus('partial'),
    // Solicitudes con entregas que el centro todavía no confirmó.
    supabase.from('solicitudes_unificadas').select('id', { count: 'exact', head: true }).gt('receipt_unconfirmed_count', 0),
    // Compras generales: líneas con cantidad y sus entregas (las anuladas no cuentan). RLS limita a lo visible.
    supabase.from('free_request_lines').select('id, description, requested_quantity, free_request:free_requests(id, request_number, created_at, closed_at)').limit(500),
    supabase.from('free_request_delivery_lines').select('free_request_line_id, delivered_quantity, delivery:free_request_deliveries(voided_at)').limit(1000),
  ])
  if ([recentResult, pendingResult, pendingCount, purchaseCount, partialCount, unconfirmedCount, freeLinesResult, freeDeliveredResult].some((result) => result.error)) return <Card><ErrorState /></Card>

  // Compras generales: cantidad pendiente por línea, con la misma regla que el detalle del pedido.

  const freeDelivered = new Map<string, number>()
  for (const row of freeDeliveredResult.data ?? []) {
    const delivery = relationOne(row.delivery as { voided_at: string | null } | { voided_at: string | null }[] | null)
    if (!delivery || delivery.voided_at !== null) continue
    const lineId = row.free_request_line_id as string
    freeDelivered.set(lineId, (freeDelivered.get(lineId) ?? 0) + Number(row.delivered_quantity))
  }
  const freePending = (freeLinesResult.data ?? []).flatMap((line) => {
    const request = relationOne(line.free_request as { id: string; request_number: number; created_at: string; closed_at: string | null } | { id: string; request_number: number; created_at: string; closed_at: string | null }[] | null)
    if (!request || request.closed_at !== null) return []
    const pending = freeLinePending(line.requested_quantity as number | null, freeDelivered.get(line.id as string) ?? 0)
    return pending > 0 ? [{ id: line.id as string, request: { id: request.id, request_number: request.request_number, created_at: request.created_at }, product: { name: line.description as string }, pending }] : []
  })

  const content = {
    recent: (recentResult.data ?? []).map((request) => ({ id: request.id as string, number: request.request_number as number, createdAt: request.created_at as string, productCount: (request.items_count as number | null) ?? 0, status: request.request_status as RequestStatus, purchase: request.purchase_requirement_number !== null, area: areas.length > 1 ? areaName(areas, request.area as string) : undefined, unconfirmed: (request.receipt_unconfirmed_count as number) > 0, discrepancy: (request.receipt_discrepancy_count as number) > 0 })),
    // Catálogo y compras generales juntos, los más recientes primero.
    pending: [
      ...(pendingResult.data ?? []).flatMap((item) => {
        const request = relationOne(item.request as { id: string; request_number: number; created_at: string } | { id: string; request_number: number; created_at: string }[] | null)
        const product = relationOne(item.product as { name: string } | { name: string }[] | null)
        return request ? [{ id: item.id as string, request, product, pending: item.pending_quantity as number }] : []
      }),
      ...freePending,
    ].sort((a, b) => b.request.created_at.localeCompare(a.request.created_at)).slice(0, PENDING_LIMIT),
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
      <div data-tour="home-metrics" className="grid grid-cols-4 gap-2 sm:grid-cols-2 sm:gap-4 xl:col-span-3 xl:grid-cols-4">
        <MetricCard compact icon={Clock} value={pendingCount.count ?? 0} label="Pendientes" tone="warning" href="/solicitudes?estado=pending" />
        <MetricCard compact icon={ShoppingCart} value={purchaseCount.count ?? 0} label="En compras" shortLabel="Compras" tone="warning" href="/solicitudes?estado=purchase" />
        <MetricCard compact icon={Truck} value={partialCount.count ?? 0} label="Entregas parciales" shortLabel="Parciales" tone="info" href="/solicitudes?estado=partial" />
        <MetricCard compact icon={PackageCheck} value={unconfirmedCount.count ?? 0} label="Por confirmar recepción" shortLabel="Recibir" tone="success" href="/solicitudes?estado=por_confirmar" />
      </div>
      <Card data-tour="home-recent" className="xl:col-span-2">
        <CardHeader className="flex-row items-center justify-between gap-3">
          <CardTitle>Últimas solicitudes</CardTitle>
          {content.recent.length > 0 && <Link href="/solicitudes" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>Ver todas<ArrowRight /></Link>}
        </CardHeader>
        <CardContent>
          {content.recent.length > 0
            ? <RequestsTable rows={content.recent} />
            : <EmptyState icon={FileText} title="Todavía no hay solicitudes" action={<Link href="/solicitudes/nueva" className={buttonVariants()}><Plus />Nueva solicitud</Link>}>Cuando realices una solicitud aparecerá en este listado.</EmptyState>}
        </CardContent>
      </Card>

      <Card data-tour="home-pending">
        <CardHeader>
          <CardTitle>Productos pendientes de recibir</CardTitle>
          <CardDescription>Productos con cantidades todavía pendientes.</CardDescription>
        </CardHeader>
        <CardContent>
          {content.pending.length > 0 ? (
            <ul className="divide-y divide-border">
              {content.pending.map(({ id, request, product, pending }) => (
                <li key={id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary-100 text-primary-600"><Package className="size-5" aria-hidden /></div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm leading-5 font-semibold text-foreground">{product?.name ?? 'Producto no disponible'}</p>
                    <Link href={`/solicitudes/${request.id}`} className="text-xs leading-4 text-foreground-secondary hover:text-primary-600 hover:underline">{formatRequestNumber(request.request_number)} · {formatDate(request.created_at)}</Link>
                  </div>
                  <p className="shrink-0 text-right text-warning">
                    <span className="block text-lg leading-6 font-bold tabular-nums">{pending}</span>
                    <span className="text-xs leading-4">pendientes</span>
                  </p>
                </li>
              ))}
            </ul>
          ) : <EmptyState icon={PackageCheck} title="No hay productos pendientes">Los productos con cantidades por recibir aparecerán aquí.</EmptyState>}
        </CardContent>
      </Card>
    </div>
  )
}

// Argentina no aplica horario de verano: los límites de día se expresan en -03:00.
const DAY_OFFSET = '-03:00'

// Indicadores de trabajo del admin (cada uno lleva al listado con el filtro equivalente) y, debajo,
// las métricas del período elegido.
async function AdminPanel({ period }: { period: MetricPeriod }) {
  const { supabase, fullName } = await requireSession()
  const today = argentinaDate(Date.now())
  // "Esperando": abiertas creadas hasta ese día inclusive (WAIT_WARNING_DAYS días calendario o más).
  const lateUntil = shiftDate(today, -WAIT_WARNING_DAYS)
  const requestCount = () => supabase.from('requests').select('id', { count: 'exact', head: true })
  const [{ count: openCount }, { count: lateCount }, { count: deliveriesToday }, { count: discrepancyCount }] = await Promise.all([
    // Misma vista que la bandeja: con pendiente o con diferencia de recepción sin resolver.
    requestCount().or(INBOX_FILTER),
    requestCount().in('request_status', openStatuses).lt('created_at', `${shiftDate(lateUntil, 1)}T00:00:00${DAY_OFFSET}`),
    supabase.from('deliveries').select('id', { count: 'exact', head: true }).is('voided_at', null).gte('created_at', `${today}T00:00:00${DAY_OFFSET}`),
    requestCount().gt('receipt_discrepancy_count', 0),
  ])

  return (
    <>
      <PageHeader title="Panel de trabajo" description={`Hola, ${fullName}.`} />
      <section className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <MetricCard icon={Inbox} value={openCount ?? 0} label="Solicitudes por atender" tone="warning" href="/solicitudes" />
        <MetricCard icon={Clock} value={lateCount ?? 0} label={`Esperando ${WAIT_WARNING_DAYS} días o más`} tone="warning" href={listHref('/solicitudes', { hasta: lateUntil })} />
        <MetricCard icon={Truck} value={deliveriesToday ?? 0} label="Entregas de hoy" tone="success" href={listHref('/entregas', { desde: today, estado: 'activa' })} />
        <MetricCard icon={TriangleAlert} value={discrepancyCount ?? 0} label="Diferencias de recepción por resolver" tone="warning" href={listHref('/solicitudes', { estado: 'con_diferencia' })} />
      </section>
      <section aria-labelledby="metrics-title" className="mt-8 sm:mt-10">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="metrics-title" className="text-xl leading-7 font-bold text-foreground">Métricas</h2>
            <p className="text-sm leading-5 text-foreground-secondary">Actividad de todos los centros y rubros, comparada con el período anterior.</p>
          </div>
          <PeriodSelect value={period} />
        </div>
        <ListPending><Suspense fallback={<MetricsSkeleton />}>
          <AdminMetricsSection period={period} />
        </Suspense></ListPending>
      </section>
    </>
  )
}
