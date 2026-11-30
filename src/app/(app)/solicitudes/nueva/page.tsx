import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import Link from 'next/link'
import { ChevronRight, CircleCheck, FileQuestion, Plus } from 'lucide-react'
import { z } from 'zod'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { ProductSelectionSkeleton, RequestSentSkeleton } from '@/components/page-skeletons'
import { PageHeader } from '@/components/page-header'
import { NewRequestWizard } from '@/components/requests/new-request-wizard'
import { RequestStepper } from '@/components/requests/request-stepper'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { getAreas, getProductTypes, selectedArea, type Area } from '@/lib/areas'
import { FreeRequestForm } from '@/components/free-requests/free-request-form'
import { FreeRequestSent } from '@/components/free-requests/free-request-sent'
import { applySearch, keyParamSchema, pageParamSchema, pageRange, pageSizeParamSchema, searchParamSchema, searchTerms } from '@/lib/filters'
import { productTypeLabel, type ProductTypeRelation } from '@/lib/product-types'
import { formatDateTime, formatRequestNumber } from '@/lib/requests'
import { requireSession } from '@/lib/session'

export default async function NewRequestPage({ searchParams }: { searchParams: Promise<{ enviada?: string; rubro?: string; buscar?: string; tipo?: string; page?: string; por_pagina?: string; modo?: string; error?: string; libre_enviado?: string }> }) {
  const session = await requireSession()
  // Compras no hace solicitudes: solo ve las que tienen requerimiento de compra.
  if (session.role === 'purchasing') redirect('/solicitudes')
  const params = await searchParams
  const sentId = z.string().uuid().safeParse(params.enviada)
  const buscar = searchParamSchema.parse(params.buscar)
  const rubro = keyParamSchema.parse(params.rubro)
  const tipo = keyParamSchema.parse(params.tipo)
  const page = pageParamSchema.parse(params.page)
  const pageSize = pageSizeParamSchema.parse(params.por_pagina)
  // Coordinador: el mismo punto de entrada ofrece pedido con catálogo o pedido libre (sin catálogo).
  const libre = session.role === 'coordinator' && params.modo === 'libre'
  const libreSent = z.string().uuid().safeParse(params.libre_enviado)
  // Mismo criterio que ProductSelection: si se muestra el cartel de rubros, el stepper tiene un paso más.
  const withArea = session.role === 'coordinator' || ((await getAreas())?.length ?? 0) > 1

  return (
    <>
      <PageHeader title="Nueva solicitud" description="Seleccioná los productos y las cantidades que necesitás." />
      {libre ? (
        libreSent.success ? (
          <>
            <RequestStepper current={4} free />
            <FreeRequestSent id={libreSent.data} />
          </>
        ) : (
          <FreeRequestForm back="/solicitudes/nueva?modo=libre" error={params.error} stepper />
        )
      ) : sentId.success ? (
        <>
          <RequestStepper current={withArea ? 4 : 3} withArea={withArea} />
          <Suspense fallback={<RequestSentSkeleton />}>
            <RequestSent id={sentId.data} />
          </Suspense>
        </>
      ) : (
        <Suspense fallback={<ProductSelectionSkeleton />}>
          <ProductSelection rubro={rubro} buscar={buscar} tipo={tipo} page={page} pageSize={pageSize} isAdmin={session.role === 'admin'} isCoordinator={session.role === 'coordinator'} withAreaStep={withArea} />
        </Suspense>
      )}
    </>
  )
}

// Búsqueda y paginación se resuelven en la base; el total general permite distinguir
// "sin resultados" de "sin productos". El catálogo se limita al rubro de la solicitud:
// con un solo rubro se usa ese; con varios, primero se elige (?rubro=).
async function ProductSelection({ rubro, buscar, tipo, page, pageSize, isAdmin, isCoordinator, withAreaStep }: { rubro?: string; buscar?: string; tipo?: string; page: number; pageSize: number; isAdmin: boolean; isCoordinator: boolean; withAreaStep: boolean }) {
  const { supabase } = await requireSession()
  const [areas, types] = await Promise.all([getAreas(), getProductTypes()])
  if (!areas || !types) return <Card><ErrorState title="No pudimos cargar los productos" /></Card>
  if (areas.length === 0) return <Card><EmptyState icon={FileQuestion} title="No tenés rubros habilitados">Pedile al administrador que te asigne un rubro para poder hacer solicitudes.</EmptyState></Card>
  // El coordinador siempre elige en el cartel (también con un solo rubro), porque ahí está la opción de pedido libre.
  const area = areas.length === 1 && !isCoordinator ? areas[0] : selectedArea(areas, rubro)
  if (!area) return <AreaPicker areas={areas} freeRequest={isCoordinator} />

  let query = supabase.from('products').select('id, name, presentation, type:product_types(label)', { count: 'exact' }).eq('active', true).eq('area', area.key)
  if (tipo) query = query.eq('product_type', tipo)
  query = applySearch(query, 'product_search_text', await searchTerms(supabase, 'productos', buscar ?? ''))
  const [productsResult, totalResult, centersResult] = await Promise.all([
    query.order('name').range(...pageRange(page, pageSize)),
    supabase.from('products').select('id', { count: 'exact', head: true }).eq('active', true).eq('area', area.key),
    // Solo el admin elige centro; el solicitante usa siempre el de su perfil.
    isAdmin ? supabase.from('health_centers').select('id, name').eq('active', true).order('name') : Promise.resolve({ data: null, error: null }),
  ])
  // PGRST103: la página pedida está fuera de rango; se trata como sin resultados.
  const loadError = (productsResult.error?.code !== 'PGRST103' && productsResult.error) || totalResult.error || centersResult.error
  if (loadError) {
    console.error('Error al cargar productos para nueva solicitud', loadError)
    return <Card><ErrorState title="No pudimos cargar los productos" /></Card>
  }
  const products = (productsResult.data ?? []).map((product) => ({ id: product.id as string, name: product.name as string, presentation: product.presentation as string, typeLabel: productTypeLabel(product.type as ProductTypeRelation) }))
  const areaTypes = types.filter((type) => type.area === area.key && type.active)
  // key: al cambiar de rubro la selección empieza de cero (una solicitud no mezcla rubros).
  return <NewRequestWizard key={area.key} area={area} canChangeArea={areas.length > 1} withAreaStep={withAreaStep} types={areaTypes} products={products} total={totalResult.count ?? 0} matching={productsResult.count ?? 0} page={page} pageSize={pageSize} buscar={buscar} tipo={tipo} centers={isAdmin ? (centersResult.data ?? []) as { id: string; name: string }[] : undefined} />
}

// Paso previo al wizard para quien tiene más de un rubro.
function AreaPicker({ areas, freeRequest }: { areas: Area[]; freeRequest: boolean }) {
  return (
    <>
      <RequestStepper current={1} withArea />
      <Card className="mx-auto max-w-xl motion-safe:animate-enter-from-below">
        <CardHeader>
          <CardTitle>Elegí el rubro</CardTitle>
          <CardDescription>Cada solicitud es de un solo rubro. Si necesitás productos de otro, hacé una solicitud aparte.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-2">
            {freeRequest && (
              <li>
                <Link href="/solicitudes/nueva?modo=libre" className="flex items-center justify-between gap-3 rounded-md border border-dashed border-border px-4 py-3 text-sm font-semibold text-foreground hover:border-primary-500 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                  <span className="flex flex-col">Compras generales<span className="text-xs font-normal text-foreground-secondary">Lo que no es de farmacia, librería ni laboratorio, escrito a mano</span></span>
                  <ChevronRight className="size-5 shrink-0 text-foreground-muted" aria-hidden />
                </Link>
              </li>
            )}
            {areas.map((area) => (
              <li key={area.key}>
                <Link href={`/solicitudes/nueva?rubro=${area.key}`} className="flex items-center justify-between gap-3 rounded-md border border-border px-4 py-3 text-sm font-semibold text-foreground hover:border-primary-500 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                  {area.name}
                  <ChevronRight className="size-5 shrink-0 text-foreground-muted" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </>
  )
}

async function RequestSent({ id }: { id: string }) {
  const { supabase } = await requireSession()
  const { data, error } = await supabase.from('requests').select('id, request_number, created_at, request_items(count)').eq('id', id).maybeSingle()
  if (error) return <Card><ErrorState /></Card>
  if (!data) return <Card><EmptyState icon={FileQuestion} title="No encontramos la solicitud" action={<Link href="/solicitudes" className={buttonVariants({ variant: 'secondary' })}>Ir a solicitudes</Link>} /></Card>

  const productCount = (data.request_items as { count: number }[] | null)?.[0]?.count ?? 0
  return (
    <Card data-workflow="sent" role="status" className="mx-auto flex max-w-xl motion-safe:animate-enter-from-below flex-col items-center gap-2 px-4 py-8 text-center sm:px-6 sm:py-10">
      <div className="mb-2 flex size-14 items-center justify-center rounded-full bg-success-muted text-success"><CircleCheck className="size-8" aria-hidden /></div>
      <h2 className="text-xl leading-7 font-bold text-foreground">Solicitud enviada correctamente</h2>
      <p className="text-sm leading-5 text-foreground-secondary">Tu solicitud quedó registrada con el número:</p>
      <p className="my-2 rounded-md bg-primary-50 px-4 py-2 text-2xl leading-8 font-bold text-primary-700">{formatRequestNumber(data.request_number as number)}</p>
      <p className="text-sm leading-5 text-foreground-secondary">Fecha: {formatDateTime(data.created_at as string)}</p>
      <p className="text-sm leading-5 text-foreground-secondary">{productCount} {productCount === 1 ? 'producto solicitado' : 'productos solicitados'}</p>
      <div className="mt-4 flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap sm:justify-center">
        <Link data-workflow="view-request" href={`/solicitudes/${data.id}`} className={buttonVariants()}>Ver solicitud</Link>
        <Link href="/solicitudes/nueva" className={buttonVariants({ variant: 'secondary' })}><Plus />Nueva solicitud</Link>
      </div>
    </Card>
  )
}
