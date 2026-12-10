-- Inicio lento: el conteo "Por confirmar recepción" (y el indicador de la barra lateral) filtraba
-- solicitudes_unificadas por receipt_unconfirmed_count. Ese filtro llama a la función por cada solicitud
-- y en producción superó el statement_timeout (57014 → 500 en la API).
-- Esta función cuenta con un join indexado y el mismo criterio: solicitudes con alguna línea activa sin recepción.
-- security invoker: las políticas RLS de requests y delivery_items aplican igual que en la vista.
-- Requiere 202612010004_free_orders_into_requests.sql (los pedidos libres ya viven en requests).
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado, con respaldo previo.

create or replace function public.count_pending_receipt_requests()
returns integer
language sql
stable
security invoker
set search_path = public
as $$
  select count(distinct r.id)::integer
  from public.requests r
  join public.delivery_items di on di.request_id = r.id and di.status = 'active'
  where not exists (select 1 from public.delivery_item_receipts rc where rc.delivery_item_id = di.id);
$$;

revoke execute on function public.count_pending_receipt_requests() from public, anon;
grant execute on function public.count_pending_receipt_requests() to authenticated;

notify pgrst, 'reload schema';
