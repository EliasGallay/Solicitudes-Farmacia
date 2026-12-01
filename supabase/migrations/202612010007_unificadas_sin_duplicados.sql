-- Pedido único, paso 4: solicitudes_unificadas no duplica los pedidos de compras generales.
-- La migración 202612010004 copió cada pedido libre a requests con el mismo id; la vista seguía uniendo las
-- filas de free_requests, así que cada pedido aparecía dos veces en el listado y en los contadores.
-- Ahora la rama de pedidos libres solo toma los que todavía no están en requests (no cambia ninguna fila).
-- Requiere 202612010004_free_orders_into_requests.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado, con respaldo previo.

create or replace view public.solicitudes_unificadas with (security_invoker = true) as
select
  r.id,
  'catalogo'::text as tipo,
  r.area::text as area,
  r.health_center_id,
  r.request_number,
  r.request_number::text as request_number_text,
  r.created_at,
  r.request_status::text as request_status,
  r.purchase_requirement_number::text as purchase_requirement_number,
  r.receipt_unconfirmed_count,
  r.receipt_discrepancy_count,
  (select count(*) from public.request_items ri where ri.request_id = r.id) as items_count,
  public.request_search_text(r) as request_search_text
from public.requests r
union all
select
  f.id,
  'compras'::text,
  'compras_generales'::text,
  f.health_center_id,
  f.request_number,
  f.request_number::text,
  f.created_at,
  public.free_request_status(f.id),
  f.purchase_requirement_number::text,
  (select count(*)
     from public.free_request_delivery_lines dl
     join public.free_request_deliveries d on d.id = dl.delivery_id and d.voided_at is null
    where d.free_request_id = f.id
      and not exists (select 1 from public.free_request_line_receipts rc where rc.delivery_line_id = dl.id)),
  (select count(*)
     from public.free_request_line_receipts rc
     join public.free_request_delivery_lines dl on dl.id = rc.delivery_line_id
     join public.free_request_deliveries d on d.id = dl.delivery_id
    where d.free_request_id = f.id and rc.difference_reason is not null and rc.resolution is null),
  (select count(*) from public.free_request_lines l where l.free_request_id = f.id),
  public.normalize_search(
    'sol-' || f.request_number || ' ' ||
    coalesce('req-' || f.purchase_requirement_number || ' ', '') ||
    coalesce((select string_agg(l.description, ' ') from public.free_request_lines l where l.free_request_id = f.id), '')
  )
from public.free_requests f
where not exists (select 1 from public.requests r where r.id = f.id);

grant select on public.solicitudes_unificadas to authenticated;

notify pgrst, 'reload schema';
