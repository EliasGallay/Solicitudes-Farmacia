import Link from 'next/link'
import { Landmark } from 'lucide-react'
import { PrintButton } from '@/components/deliveries/print-button'
import { buttonVariants } from '@/components/ui/button'
import { formatDateTime, formatDeliveryNumber, formatRequestNumber } from '@/lib/requests'
import { requireRole } from '@/lib/session'

// Remito imprimible de una entrega de compras generales. Mismo diseño que el remito de catálogo (/remitos/[id]),
// con los datos del pedido libre. Devuelve null si el id no es una entrega de compras generales.
export async function FreeDeliveryNote({ id }: { id: string }) {
  const { supabase } = await requireRole('admin')
  const { data: delivery } = await supabase
    .from('free_request_deliveries')
    .select('id, free_request_id, delivery_number, delivered_at, delivered_by, comment, voided_at, voided_by, void_reason, lines:free_request_delivery_lines(delivered_quantity, line:free_request_lines(description))')
    .eq('id', id)
    .maybeSingle()
  if (!delivery) return null

  const [{ data: request }, { data: names }] = await Promise.all([
    supabase.from('free_requests').select('request_number, created_at, created_by, health_center:health_centers(name)').eq('id', delivery.free_request_id).maybeSingle(),
    supabase.rpc('free_request_actor_names', { target_free_request_id: delivery.free_request_id }),
  ])
  const nameOf = (userId: string | null | undefined) => (userId ? (names ?? []).find((row: { user_id: string }) => row.user_id === userId)?.full_name ?? null : null)
  const center = Array.isArray(request?.health_center) ? request?.health_center[0] : request?.health_center
  const lines = (delivery.lines ?? []).map((line) => {
    const relation = line.line as unknown as { description: string } | { description: string }[] | null
    const description = Array.isArray(relation) ? relation[0]?.description : relation?.description
    return { description: description ?? '', quantity: Number(line.delivered_quantity) }
  })
  const units = lines.reduce((total, line) => total + line.quantity, 0)
  const voided = Boolean(delivery.voided_at)

  return (
    <div className="min-h-dvh bg-page py-6 print:bg-white print:py-0">
      <div className="mx-auto mb-4 flex max-w-3xl items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/solicitudes/${delivery.free_request_id}`} className={buttonVariants({ variant: 'ghost' })}>Volver a la solicitud</Link>
        <PrintButton />
      </div>

      <main className="relative mx-auto max-w-3xl overflow-hidden rounded-lg border border-border bg-surface p-8 text-foreground shadow-card print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
        {voided && (
          <p className="pointer-events-none absolute inset-0 flex -rotate-12 items-center justify-center text-7xl font-black tracking-widest text-danger/20 uppercase select-none" aria-hidden>Anulado</p>
        )}

        <header className="flex items-start justify-between gap-6 border-b-2 border-foreground pb-4">
          <div className="flex items-center gap-3">
            <Landmark className="size-10 shrink-0" aria-hidden />
            <div>
              <p className="text-sm font-bold tracking-wide uppercase">Municipalidad de Funes</p>
              <p className="text-sm text-foreground-secondary">Secretaría de Salud · Solicitudes de Insumos</p>
            </div>
          </div>
          <div className="text-right">
            <p className="text-xs tracking-wide text-foreground-secondary uppercase">Remito</p>
            <p className="text-2xl font-bold tabular-nums">{formatDeliveryNumber(delivery.delivery_number)}</p>
            <p className="text-sm">{formatDateTime(delivery.delivered_at)}</p>
          </div>
        </header>

        {voided && <p className="mt-4 rounded-md border border-danger p-3 text-sm text-danger">Remito anulado el {formatDateTime(delivery.voided_at!)} por {nameOf(delivery.voided_by) ?? 'un usuario'}. Motivo: {delivery.void_reason}.</p>}

        <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
          <div><dt className="text-foreground-secondary">Centro de salud</dt><dd className="font-semibold">{center?.name ?? '—'}</dd></div>
          <div><dt className="text-foreground-secondary">Solicitud</dt><dd className="font-semibold">{formatRequestNumber(request?.request_number ?? 0)} · {request ? formatDateTime(request.created_at) : '—'}</dd></div>
          <div><dt className="text-foreground-secondary">Rubro</dt><dd className="font-semibold">Compras generales</dd></div>
          {nameOf(request?.created_by) && <div><dt className="text-foreground-secondary">Solicitado por</dt><dd className="font-semibold">{nameOf(request?.created_by)}</dd></div>}
        </dl>

        <table className="mt-6 w-full border-collapse text-sm">
          <thead>
            <tr className="border-y border-foreground text-left">
              <th className="py-2 pr-3 font-semibold">Producto</th>
              <th className="py-2 text-right font-semibold">Cantidad</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => (
              <tr key={index} className="border-b border-border break-inside-avoid">
                <td className="py-2 pr-3">{line.description}</td>
                <td className="py-2 text-right font-semibold tabular-nums">{line.quantity}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-foreground">
              <td className="py-2 font-semibold">Total: {lines.length} {lines.length === 1 ? 'ítem' : 'ítems'}</td>
              <td className="py-2 text-right font-bold tabular-nums">{units}</td>
            </tr>
          </tfoot>
        </table>

        {delivery.comment && (
          <section className="mt-6 text-sm">
            <p className="text-foreground-secondary">Nota</p>
            <p className="whitespace-pre-wrap">{delivery.comment}</p>
          </section>
        )}

        <section className="mt-16 grid grid-cols-2 gap-10 text-sm break-inside-avoid">
          <div>
            <div className="h-16 border-b border-foreground" />
            <p className="mt-2 font-semibold">Entregó</p>
            <p className="text-foreground-secondary">{nameOf(delivery.delivered_by) ?? ''}</p>
          </div>
          <div>
            <div className="h-16 border-b border-foreground" />
            <p className="mt-2 font-semibold">Recibió</p>
            <p className="text-foreground-secondary">Firma, aclaración y fecha</p>
          </div>
        </section>
      </main>
    </div>
  )
}
