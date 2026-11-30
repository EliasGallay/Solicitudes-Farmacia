import { redirect } from 'next/navigation'

// Los pedidos de compra general son solicitudes más de la lista: el detalle vive en /solicitudes/[id].
export default async function FreeRequestRedirectPage({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/solicitudes/${(await params).id}`)
}
