import { redirect } from 'next/navigation'

// Los pedidos de compra general son solicitudes más: se ven en Solicitudes, filtrados por tipo.
export default function FreeRequestsRedirectPage() {
  redirect('/solicitudes?rubro=compras_generales')
}
