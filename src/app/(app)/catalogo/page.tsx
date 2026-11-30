import { FiltersDisclosure } from '@/components/filter-disclosure'
import { Suspense } from 'react'
import { ListPending } from '@/components/list-transition'
import Link from 'next/link'
import { ArrowRight, ChevronRight, Package, Plus, SearchX } from 'lucide-react'
import { z } from 'zod'
import { CatalogFilters } from '@/components/catalog/catalog-filters'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { ListFooter } from '@/components/list-footer'
import { RequestListSkeleton } from '@/components/page-skeletons'
import { PageHeader } from '@/components/page-header'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { MobileList, MobileListItem } from '@/components/ui/mobile-list'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { areaName, getAreas, getProductTypes, selectedArea, type Area } from '@/lib/areas'
import { applySearch, keyParamSchema, listHref, pageParamSchema, pageRange, pageSizeParam, pageSizeParamSchema, searchParamSchema, searchTerms } from '@/lib/filters'
import { productTypeLabel, type ProductTypeRelation } from '@/lib/product-types'
import { requireSession } from '@/lib/session'

const filtersSchema = z.object({
  rubro: keyParamSchema,
  buscar: searchParamSchema,
  tipo: keyParamSchema,
  page: pageParamSchema,
  por_pagina: pageSizeParamSchema,
})
type Filters = z.infer<typeof filtersSchema>

function pageHref(filters: Filters, page: number) {
  return listHref('/catalogo', { rubro: filters.rubro, buscar: filters.buscar, tipo: filters.tipo, por_pagina: pageSizeParam(filters.por_pagina) }, page)
}

export default async function CatalogPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireSession()
  const filters = filtersSchema.parse(await searchParams)
  const [areas, allTypes] = await Promise.all([getAreas(), getProductTypes()])
  // Con un solo rubro no hay filtro de rubro y el tipo es de ese rubro. Con varios, el tipo
  // depende del rubro elegido: las claves de tipo pueden repetirse entre rubros.
  const multipleAreas = (areas ?? []).length > 1
  const area = multipleAreas ? selectedArea(areas ?? [], filters.rubro) : areas?.[0]
  if (!multipleAreas || !area) filters.rubro = undefined
  const types = area ? (allTypes ?? []).filter((type) => type.area === area.key && type.active) : []
  if (!area) filters.tipo = undefined

  return (
    <>
      <PageHeader
        title="Catálogo"
        description="Consultá los productos disponibles para solicitar."
        actions={<Link href="/solicitudes/nueva" className={buttonVariants()}><Plus />Nueva solicitud</Link>}
      />
      <FiltersDisclosure>
              <CatalogFilters areas={multipleAreas ? areas ?? [] : undefined} rubro={filters.rubro} types={types} buscar={filters.buscar} tipo={filters.tipo} />
      </FiltersDisclosure>
      <Card>
        <ListPending><Suspense fallback={<RequestListSkeleton rows={filters.por_pagina} />}>
          <ProductList filters={filters} areas={multipleAreas ? areas ?? [] : undefined} />
        </Suspense></ListPending>
      </Card>
    </>
  )
}

// Solo productos activos: la política RLS ya los restringe para el solicitante y se explicita acá.
async function ProductList({ filters, areas }: { filters: Filters; areas?: Area[] }) {
  const { supabase } = await requireSession()
  let query = supabase.from('products').select('id, area, name, presentation, type:product_types(label)', { count: 'exact' }).eq('active', true)
  if (filters.rubro) query = query.eq('area', filters.rubro)
  if (filters.tipo) query = query.eq('product_type', filters.tipo)
  // Cada palabra (o una parecida, por errores de tipeo) debe aparecer en nombre o presentación, sin
  // distinguir acentos (product_search_text).
  query = applySearch(query, 'product_search_text', await searchTerms(supabase, 'productos', filters.buscar ?? ''))
  const { data, count, error } = await query.order('name').range(...pageRange(filters.page, filters.por_pagina))

  // PGRST103: la página pedida está fuera de rango; se trata como sin resultados.
  if (error && error.code !== 'PGRST103') return <ErrorState title="No pudimos cargar el catálogo" />

  const products = (data ?? []).map((product) => ({ id: product.id as string, name: product.name as string, presentation: product.presentation as string, typeLabel: productTypeLabel(product.type as ProductTypeRelation), area: areas ? areaName(areas, product.area as string) : undefined }))
  const total = count ?? 0
  if (products.length === 0) {
    return filters.rubro || filters.buscar || filters.tipo || total > 0
      ? <EmptyState icon={SearchX} title="No encontramos productos">Probá modificando los filtros aplicados.</EmptyState>
      : <EmptyState icon={Package} title="Todavía no hay productos disponibles">Cuando se carguen productos aparecerán en este catálogo.</EmptyState>
  }

  return (
    <>
      <CardContent className="pt-5">
        <MobileList>
          {products.map((product) => (
            <MobileListItem key={product.id} className="py-0 first:pt-0 last:pb-0">
              <Link href={`/catalogo/${product.id}`} aria-label={`Ver ${product.name}`} className="-mx-2 flex items-center gap-3 rounded-md px-2 py-3 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                <div className="min-w-0 flex-1">
                  <p className="text-sm leading-5 font-semibold break-words text-foreground">{product.name}</p>
                  <p className="mt-0.5 text-xs leading-4 break-words text-foreground-secondary">{[product.area, product.typeLabel, product.presentation].filter(Boolean).join(' · ')}</p>
                </div>
                <ChevronRight className="size-5 shrink-0 text-foreground-muted" aria-hidden />
              </Link>
            </MobileListItem>
          ))}
        </MobileList>
        <Table containerClassName="hidden md:block" className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead>Producto</TableHead>
              {areas && <TableHead className="w-36">Rubro</TableHead>}
              <TableHead className="w-40">Tipo</TableHead>
              <TableHead className="w-56">Presentación</TableHead>
              <TableHead className="w-28 text-right">Acciones</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {products.map((product) => (
              <TableRow key={product.id}>
                <TableCell className="font-semibold">{product.name}</TableCell>
                {areas && <TableCell>{product.area}</TableCell>}
                <TableCell>{product.typeLabel}</TableCell>
                <TableCell className="text-foreground-secondary">{product.presentation}</TableCell>
                <TableCell className="text-right">
                  <Link href={`/catalogo/${product.id}`} aria-label={`Ver ${product.name}`} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>Ver<ArrowRight /></Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <CardFooter divided><ListFooter page={filters.page} pageSize={filters.por_pagina} shown={products.length} total={total} noun="productos" hrefFor={(page) => pageHref(filters, page)} /></CardFooter>
    </>
  )
}
