'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { ArrowLeft, ArrowRight, Minus, PackageSearch, Plus, Search, Send, Trash2 } from 'lucide-react'
import { submitRequest } from '@/app/request-actions'
import { EmptyState } from '@/components/empty-state'
import { ListFooter } from '@/components/list-footer'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MobileList, MobileListHeader, MobileListItem } from '@/components/ui/mobile-list'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { usePageHref, useSearchFilter, useUrlFilters } from '@/hooks/use-url-filters'
import { OBSERVATIONS_MAX_LENGTH } from '@/lib/requests'
import { cn } from '@/lib/utils'
import { RequestStepper } from './request-stepper'

export type WizardProduct = { id: string; name: string; presentation: string; typeLabel: string }
type Product = WizardProduct
type TypeOption = { key: string; label: string }

type Center = { id: string; name: string }

const ALL_TYPES = 'todos'

// Anchos de columna compartidos por la selección y la revisión (tabla con layout fijo).
const TYPE_COLUMN = 'w-40'
const PRESENTATION_COLUMN = 'w-56'
const QUANTITY_COLUMN = 'w-48'

function parseQuantity(value: string) {
  return /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null
}

// Barra de acciones del paso: fija al pie en mobile para no tener que recorrer todo el listado.
const stepActionsClasses = 'sticky bottom-0 z-10 -mx-4 mt-4 flex items-center gap-3 border-t border-border bg-surface px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-elevated sm:static sm:mx-0 sm:flex-wrap sm:gap-4 sm:border-0 sm:bg-transparent sm:p-0 sm:shadow-none'

function productSubtitle(product: Product) {
  return `${product.typeLabel} · ${product.presentation}`
}

// `products` llega ya filtrado por el servidor según `area`, `buscar` y `tipo`; la selección se conserva entre búsquedas.
// `types`: tipos activos del rubro, para el filtro. `canChangeArea`: el usuario tiene más de un rubro.
// `centers` solo se recibe para el admin, que debe elegir el centro de la solicitud.
export function NewRequestWizard({ area, canChangeArea, withAreaStep, types, products, total, matching, page, pageSize, buscar, tipo, centers }: { area: { key: string; name: string }; canChangeArea: boolean; withAreaStep: boolean; types: TypeOption[]; products: Product[]; total: number; matching: number; page: number; pageSize: number; buscar?: string; tipo?: string; centers?: Center[] }) {
  const [step, setStep] = useState<1 | 2>(1)
  const search = useSearchFilter('buscar', buscar)
  const typeFilter = useUrlFilters()
  const pageHref = usePageHref()
  const filtering = search.pending || typeFilter.pending
  // Cantidades como texto para permitir edición libre; solo se validan al avanzar.
  const [selection, setSelection] = useState<Record<string, { product: Product; quantity: string }>>({})
  const [observations, setObservations] = useState('')
  const [centerId, setCenterId] = useState<string>()
  const [error, setError] = useState<string>()
  const [pending, startTransition] = useTransition()

  const selected = Object.values(selection)
  const allValid = selected.length > 0 && selected.every((entry) => parseQuantity(entry.quantity) !== null)
  const canSubmit = allValid && (!centers || Boolean(centerId))

  function setQuantity(product: Product, quantity: string) {
    setSelection((current) => ({ ...current, [product.id]: { product, quantity } }))
  }

  function changeBy(product: Product, delta: number) {
    const next = (parseQuantity(selection[product.id]?.quantity ?? '') ?? 0) + delta
    if (next <= 0) remove(product.id)
    else setQuantity(product, String(next))
  }

  // Stepper de cantidad o "Agregar". `block`: ocupa todo el ancho (listado mobile). `keepOne`: en la
  // revisión, restar no quita el producto (para eso está el botón Quitar).
  function quantityControl(product: Product, { block = false, keepOne = false } = {}) {
    const value = selection[product.id]?.quantity
    const invalid = value !== undefined && parseQuantity(value) === null
    return (
      <>
        {value !== undefined ? (
          <div className={cn('items-center gap-1', block ? 'flex' : 'inline-flex')}>
            <Button variant="secondary" size={block ? 'icon' : 'icon-sm'} aria-label={`Restar una unidad de ${product.name}`} disabled={pending || (keepOne && (parseQuantity(value) ?? 0) <= 1)} onClick={() => changeBy(product, -1)}><Minus /></Button>
            <Input type="number" inputMode="numeric" min={1} step={1} aria-label={`Cantidad de ${product.name}`} aria-invalid={invalid || undefined} className={cn('text-center tabular-nums', block ? 'h-10 flex-1' : 'h-9 w-20')} disabled={pending} value={value} onChange={(event) => setQuantity(product, event.target.value)} />
            <Button variant="secondary" size={block ? 'icon' : 'icon-sm'} aria-label={`Sumar una unidad de ${product.name}`} disabled={pending} onClick={() => changeBy(product, 1)}><Plus /></Button>
          </div>
        ) : <Button variant="secondary" size={block ? 'default' : 'sm'} className={block ? 'w-full' : 'w-36'} onClick={() => setQuantity(product, '1')}>Agregar</Button>}
        {invalid && <p className={cn('mt-1 text-xs text-danger', !block && 'text-right')}>Ingresá una cantidad entera mayor a 0.</p>}
      </>
    )
  }

  function remove(id: string) {
    setSelection((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))
  }

  function submit() {
    setError(undefined)
    const items = selected.map((entry) => ({ product_id: entry.product.id, quantity: parseQuantity(entry.quantity) ?? 0 }))
    startTransition(async () => {
      const result = await submitRequest(area.key, items, observations.trim() || undefined, centerId)
      if (result?.error) setError(result.error)
    })
  }

  if (step === 2) {
    return (
      <>
        <RequestStepper current={withAreaStep ? 3 : 2} withArea={withAreaStep} />
        <Card data-workflow="review" className="motion-safe:animate-enter-from-below">
          <CardHeader>
            <CardTitle>Revisar solicitud</CardTitle>
            <CardDescription>Verificá los productos y ajustá las cantidades antes de enviar la solicitud.{canChangeArea && <> Rubro: <span className="font-semibold text-foreground">{area.name}</span>.</>}</CardDescription>
          </CardHeader>
          <CardContent>
            {centers && (
              <div className="mb-6 flex w-full max-w-md flex-col gap-2">
                <Label htmlFor="centro">Centro de salud</Label>
                <Select value={centerId} onValueChange={setCenterId} disabled={pending}>
                  <SelectTrigger id="centro"><SelectValue placeholder="Seleccionar centro" /></SelectTrigger>
                  <SelectContent>{centers.map((center) => <SelectItem key={center.id} value={center.id}>{center.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            {selected.length > 0 ? (
              <>
                <MobileList>
                  {selected.map(({ product }) => (
                    <MobileListItem key={product.id}>
                      <MobileListHeader title={product.name} subtitle={productSubtitle(product)} aside={<Button variant="ghost" size="icon" className="-mt-2 -mr-2 text-danger hover:bg-danger-muted" aria-label={`Quitar ${product.name}`} disabled={pending} onClick={() => remove(product.id)}><Trash2 /></Button>} />
                      <div>{quantityControl(product, { block: true, keepOne: true })}</div>
                    </MobileListItem>
                  ))}
                </MobileList>
                <Table containerClassName="hidden md:block" className="table-fixed">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Producto</TableHead>
                      <TableHead className={TYPE_COLUMN}>Tipo</TableHead>
                      <TableHead className={PRESENTATION_COLUMN}>Presentación</TableHead>
                      <TableHead className={cn(QUANTITY_COLUMN, 'text-right')}>Cantidad</TableHead>
                      <TableHead className="w-24 text-right">Acciones</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {selected.map(({ product }) => (
                      <TableRow key={product.id}>
                        <TableCell className="font-semibold break-words">{product.name}</TableCell>
                        <TableCell className="break-words">{product.typeLabel}</TableCell>
                        <TableCell className="break-words text-foreground-secondary">{product.presentation}</TableCell>
                        <TableCell className="text-right">{quantityControl(product, { keepOne: true })}</TableCell>
                        <TableCell className="text-right">
                          <Button variant="ghost" size="icon-sm" className="text-danger hover:bg-danger-muted" aria-label={`Quitar ${product.name}`} disabled={pending} onClick={() => remove(product.id)}><Trash2 /></Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </>
            ) : <EmptyState icon={PackageSearch} title="No hay productos seleccionados">Volvé al paso anterior para agregar productos.</EmptyState>}
            <div data-workflow="observations" className="mt-6 flex flex-col gap-2">
              <Label htmlFor="observaciones">Observaciones (opcional)</Label>
              <Textarea id="observaciones" rows={3} maxLength={OBSERVATIONS_MAX_LENGTH} placeholder="Agregá alguna nota o comentario para esta solicitud..." aria-describedby="observaciones-ayuda" disabled={pending} value={observations} onChange={(event) => setObservations(event.target.value)} />
              <p id="observaciones-ayuda" className="text-right text-xs text-foreground-muted">{observations.length}/{OBSERVATIONS_MAX_LENGTH}</p>
            </div>
            {error && <Alert variant="destructive" className="mt-4">{error}</Alert>}
          </CardContent>
        </Card>
        {/* Acciones del paso: fuera de la card, a nivel del wizard. */}
        <div className={cn(stepActionsClasses, 'sm:justify-between')}>
          <Button variant="secondary" className="flex-1 sm:flex-none" disabled={pending} onClick={() => setStep(1)}><ArrowLeft />Volver</Button>
          <Button data-workflow="submit" className="flex-1 sm:flex-none" disabled={pending || !canSubmit} onClick={submit}>{pending ? 'Enviando...' : 'Enviar solicitud'}<Send /></Button>
        </div>
      </>
    )
  }

  return (
    <>
      <RequestStepper current={withAreaStep ? 2 : 1} withArea={withAreaStep} />
      <Card data-workflow="products" className="motion-safe:animate-enter-from-below">
        <CardHeader>
          <CardTitle>Buscar y agregar productos</CardTitle>
          {canChangeArea && (
            <CardDescription>
              Rubro: <span className="font-semibold text-foreground">{area.name}</span>{' · '}
              <Link href="/solicitudes/nueva" className="inline-flex min-h-11 items-center font-medium text-primary-600 hover:underline sm:min-h-0">Cambiar rubro</Link>
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
            <div data-workflow="search" className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <div className="relative w-full sm:min-w-64 sm:flex-1 md:max-w-md">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-foreground-muted" aria-hidden />
              <Input type="search" aria-label="Buscar producto por nombre" placeholder="Buscar producto por nombre..." className="pl-9" value={search.value} onChange={(event) => search.setValue(event.target.value)} />
            </div>
            <Select value={tipo ?? ALL_TYPES} onValueChange={(value) => typeFilter.setFilters({ tipo: value === ALL_TYPES ? undefined : value })}>
              <SelectTrigger aria-label="Filtrar por tipo" className="sm:w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_TYPES}>Todos los tipos</SelectItem>
                {types.map((type) => <SelectItem key={type.key} value={type.key}>{type.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {products.length > 0 ? (
            <>
              <MobileList aria-busy={filtering} className={cn('transition-opacity', filtering && 'opacity-60')}>
                {products.map((product) => (
                  <MobileListItem key={product.id}>
                    <MobileListHeader title={product.name} subtitle={productSubtitle(product)} />
                    <div>{quantityControl(product, { block: true })}</div>
                  </MobileListItem>
                ))}
              </MobileList>
              {/* Anchos fijos: al filtrar o paginar, las columnas no se mueven según el contenido. */}
              <Table aria-busy={filtering} containerClassName="hidden md:block" className={cn('table-fixed transition-opacity', filtering && 'opacity-60')}>
                <TableHeader>
                  <TableRow>
                    <TableHead>Producto</TableHead>
                    <TableHead className={TYPE_COLUMN}>Tipo</TableHead>
                    <TableHead className={PRESENTATION_COLUMN}>Presentación</TableHead>
                    <TableHead className={cn(QUANTITY_COLUMN, 'text-right')}>Cantidad</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {products.map((product) => (
                    <TableRow key={product.id}>
                      <TableCell className="font-semibold break-words">{product.name}</TableCell>
                      <TableCell className="break-words">{product.typeLabel}</TableCell>
                      <TableCell className="break-words text-foreground-secondary">{product.presentation}</TableCell>
                      <TableCell className="text-right">{quantityControl(product)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          ) : total > 0
            ? <EmptyState icon={PackageSearch} title="No encontramos productos">Probá modificando los filtros aplicados.</EmptyState>
            : <EmptyState icon={PackageSearch} title="No hay productos disponibles">Todavía no hay productos activos para solicitar.</EmptyState>}
        </CardContent>
        {/* La paginación va pegada a la tabla que controla. */}
        {products.length > 0 && <CardFooter divided><ListFooter page={page} pageSize={pageSize} shown={products.length} total={matching} noun="productos" hrefFor={pageHref} /></CardFooter>}
      </Card>
      {/* Acción del paso: flotante en el borde inferior derecho para que siempre esté visible.
          El espaciador evita que tape la paginación al final del listado. Sin contador: "N productos"
          se confundía con unidades; las cantidades se ven y se ajustan en la revisión. */}
      <div aria-hidden className="h-20" />
      {/* Misma barra inferior que el paso de revisión: la acción queda en el borde y no tapa los botones "Agregar". */}
      <div className={stepActionsClasses}>
        <Button data-workflow="next" className="flex-1 sm:flex-none" disabled={!allValid} onClick={() => setStep(2)}>Siguiente ({selected.length} {selected.length === 1 ? 'producto' : 'productos'})<ArrowRight /></Button>
      </div>
    </>
  )
}
