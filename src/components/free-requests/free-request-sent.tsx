import Link from 'next/link'
import { CircleCheck, ClipboardList } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

// Confirmación de un pedido de compra general enviado (paso 3 del recorrido de Nueva solicitud).
export function FreeRequestSent({ id }: { id: string }) {
  return (
    <Card data-workflow="sent" role="status" className="mx-auto flex max-w-xl motion-safe:animate-enter-from-below flex-col items-center gap-2 px-4 py-8 text-center sm:px-6 sm:py-10">
      <div className="mb-2 flex size-14 items-center justify-center rounded-full bg-success-muted text-success"><CircleCheck className="size-8" aria-hidden /></div>
      <h2 className="text-xl font-bold text-foreground">Pedido de compra general enviado</h2>
      <p className="text-sm text-foreground-secondary">Lo vas a ver en la lista de pedidos de tu centro, con su estado.</p>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row">
        <Link href={`/solicitudes/${id}`} className={buttonVariants({ variant: 'secondary' })}><ClipboardList />Ver el pedido</Link>
        <Link href="/solicitudes/nueva?modo=libre" className={buttonVariants()}>Hacer otro pedido</Link>
      </div>
    </Card>
  )
}
