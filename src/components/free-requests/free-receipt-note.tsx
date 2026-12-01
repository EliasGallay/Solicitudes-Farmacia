import Link from 'next/link'
import type { ReactNode } from 'react'
import { Landmark } from 'lucide-react'
import { PrintButton } from '@/components/deliveries/print-button'
import { buttonVariants } from '@/components/ui/button'
import { formatDateTime, formatDeliveryNumber, formatRequestNumber } from '@/lib/requests'
import { requireSession } from '@/lib/session'

type Receipt = { received_by: string; received_quantity: number | null; difference_reason: string | null; received_at: string; resolution: string | null; resolution_note: string | null } | { received_by: string; received_quantity: number | null; difference_reason: string | null; received_at: string; resolution: string | null; resolution_note: string | null }[] | null
type Line = { id: string; free_request_line_id: string; delivered_quantity: number; receipt: Receipt }

const one = <T,>(value: T | T[] | null | undefined): T | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null))

// Estado de una línea en la constancia: lo que el centro informó y, si faltó algo, qué se resolvió.
function lineStatus(line: Line) {
  const receipt = one(line.receipt)
  if (!receipt) return { text: 'Sin confirmar', tone: 'text-foreground-secondary' }
  const received = receipt.received_quantity
  if (received === null || received >= line.delivered_quantity) return { text: 'Conforme', tone: 'text-success' }
  const missing = line.delivered_quantity - received
  const resolution = receipt.resolution === 'reenviar' ? 'se reenvía' : receipt.resolution === 'cerrar' ? 'faltante cerrado' : 'en revisión'
  return { text: `Faltó ${missing} (${resolution})`, tone: 'text-warning' }
}

// Constancia de recepción de una entrega de pedido libre, para imprimir como la de catálogo. Devuelve null
// si el id no es una entrega de pedido libre, así la página de catálogo puede seguir su camino.
export async function FreeReceiptNote({ id }: { id: string }) {
  const { supabase, centerName: ownCenter } = await requireSession()
  const { data: delivery } = await supabase
    .from('free_request_deliveries')
    .select('id, delivery_number, delivered_at, delivered_by, voided_at, free_request_id, lines:free_request_delivery_lines(id, free_request_line_id, delivered_quantity, receipt:free_request_line_receipts(received_by, received_quantity, difference_reason, received_at, resolution, resolution_note))')
    .eq('id', id)
    .maybeSingle()
  if (!delivery) return null

  const [{ data: request }, { data: names }, { data: productLines }] = await Promise.all([
    supabase.from('free_requests').select('request_number, created_at, health_center:health_centers(name)').eq('id', delivery.free_request_id).maybeSingle(),
    supabase.rpc('free_request_actor_names', { target_free_request_id: delivery.free_request_id }),
    supabase.from('free_request_lines').select('id, description').eq('free_request_id', delivery.free_request_id),
  ])
  const nameOf = new Map<string, string>(((names ?? []) as { user_id: string; full_name: string }[]).map((row) => [row.user_id, row.full_name] as const))
  const descriptionOf = new Map((productLines ?? []).map((line) => [line.id, line.description] as const))
  const center = one(request?.health_center as { name: string } | { name: string }[] | null)?.name ?? ownCenter ?? '—'
  const lines = (delivery.lines ?? []) as Line[]
  const confirmed = lines.filter((line) => one(line.receipt))
  const detailHref = `/solicitudes/${delivery.free_request_id}`

  const shell = (children: ReactNode) => (
    <div className="min-h-dvh bg-page py-6 print:bg-white print:py-0">
      <div className="mx-auto mb-4 flex max-w-3xl items-center justify-between gap-3 px-4 print:hidden">
        <Link href={detailHref} className={buttonVariants({ variant: 'ghost' })}>Volver a la solicitud</Link>
        <PrintButton />
      </div>
      <main className="mx-auto max-w-3xl overflow-hidden rounded-lg border border-border bg-surface p-8 text-foreground shadow-card print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
        {children}
      </main>
    </div>
  )

  if (delivery.voided_at || confirmed.length === 0) {
    return shell(
      <p className="text-foreground-secondary">
        {delivery.voided_at
          ? `La entrega ${formatDeliveryNumber(delivery.delivery_number)} fue anulada: no tiene constancia de recepción.`
          : `Todavía no se confirmó la recepción de la entrega ${formatDeliveryNumber(delivery.delivery_number)}.`}
      </p>,
    )
  }

  const pendingLines = lines.length - confirmed.length
  const hasDifferences = lines.some((line) => one(line.receipt)?.difference_reason)

  return shell(
    <>
      <header className="flex items-start justify-between gap-6 border-b-2 border-foreground pb-4">
        <div className="flex items-center gap-3">
          <Landmark className="size-10 shrink-0" aria-hidden />
          <div>
            <p className="text-sm font-bold tracking-wide uppercase">Municipalidad de Funes</p>
            <p className="text-sm text-foreground-secondary">Secretaría de Salud · Compras generales</p>
          </div>
        </div>
        <div className="text-right">
          <p className="text-xs tracking-wide text-foreground-secondary uppercase">Constancia de recepción</p>
          <p className="text-2xl font-bold tabular-nums">{formatDeliveryNumber(delivery.delivery_number)}</p>
          <p className="text-sm">Entregado el {formatDateTime(delivery.delivered_at)}</p>
        </div>
      </header>

      {pendingLines > 0 && (
        <p className="mt-4 rounded-md border border-warning p-3 text-sm text-warning">
          Recepción parcial: {pendingLines === 1 ? 'falta confirmar 1 producto' : `faltan confirmar ${pendingLines} productos`} de esta entrega.
        </p>
      )}

      <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
        <div><dt className="text-foreground-secondary">Centro de salud</dt><dd className="font-semibold">{center}</dd></div>
        <div><dt className="text-foreground-secondary">Solicitud</dt><dd className="font-semibold">{request ? formatRequestNumber(request.request_number) : '—'}{request ? ` · ${formatDateTime(request.created_at)}` : ''}</dd></div>
        <div><dt className="text-foreground-secondary">Entregó</dt><dd className="font-semibold">{nameOf.get(delivery.delivered_by) ?? 'Usuario'}</dd></div>
      </dl>

      <table className="mt-6 w-full border-collapse text-sm">
        <thead>
          <tr className="border-y border-foreground text-left">
            <th className="py-2 pr-4">Producto</th>
            <th className="py-2 pr-4 text-right">Entregado</th>
            <th className="py-2 pr-4 text-right">Recibido</th>
            <th className="py-2">Estado</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => {
            const receipt = one(line.receipt)
            const status = lineStatus(line)
            return (
              <tr key={line.id} className="border-b border-border align-top">
                <td className="py-2 pr-4 font-semibold">{descriptionOf.get(line.free_request_line_id) ?? 'Producto'}</td>
                <td className="py-2 pr-4 text-right tabular-nums">{line.delivered_quantity}</td>
                <td className="py-2 pr-4 text-right tabular-nums">{receipt ? (receipt.received_quantity ?? 'confirmado') : '—'}</td>
                <td className={`py-2 ${status.tone}`}>{status.text}</td>
              </tr>
            )
          })}
        </tbody>
      </table>

      {hasDifferences && (
        <div className="mt-6 text-sm">
          <p className="font-semibold">Diferencias informadas por el centro</p>
          <ul className="mt-2 list-disc pl-5">
            {lines.map((line) => {
              const receipt = one(line.receipt)
              if (!receipt?.difference_reason) return null
              return <li key={line.id}>{descriptionOf.get(line.free_request_line_id)}: «{receipt.difference_reason}»</li>
            })}
          </ul>
        </div>
      )}
    </>,
  )
}
