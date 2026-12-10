-- Listados e inicio lentos: la vista solicitudes_unificadas calculaba estado, pendiente y conteos de recepción
-- llamando funciones por cada solicitud. Cualquier filtro sobre esas columnas (estado, "Por confirmar",
-- "Con diferencia", "En compras", conteos del inicio) hacía timeout en producción (57014 → 500).
-- Esta versión calcula lo mismo con agregados de conjunto: una pasada por las líneas, las entregas y las recepciones.
-- Las reglas son las de request_status (202611180002) y las de receipt_*_count (202610040001):
--   unified    → la solicitud es origen de una unificación (request_merges);
--   received   → pendiente 0, entregado > 0, sin recepción sin confirmar ni diferencia sin resolver;
--   purchase   → pendiente > 0, entregado 0 y con requerimiento de compra;
--   resto      → quantity_status(entregado, pendiente).
-- Misma forma de columnas y tipos que antes. Se verifica con supabase/checks/listados-conjunto.sql.
-- Requiere 202611180002_unified_requests.sql y 202612010004_free_orders_into_requests.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado, con respaldo previo.

create or replace view public.solicitudes_unificadas with (security_invoker = true) as
with delivered_by_item as (
  select di.request_item_id,
    sum(case when rc.resolved_at is not null then rc.received_quantity else di.current_quantity end) as delivered
  from public.delivery_items di
  left join public.delivery_item_receipts rc on rc.delivery_item_id = di.id
  where di.status = 'active'
  group by di.request_item_id
),
request_totals as (
  select ri.request_id,
    count(*) as items_count,
    sum(coalesce(d.delivered, 0)) as delivered,
    sum(greatest(ri.requested_quantity - ri.closed_quantity - coalesce(d.delivered, 0), 0)) as pending
  from public.request_items ri
  left join delivered_by_item d on d.request_item_id = ri.id
  group by ri.request_id
),
unconfirmed as (
  select di.request_id, count(*) as n
  from public.delivery_items di
  where di.status = 'active'
    and not exists (select 1 from public.delivery_item_receipts rc where rc.delivery_item_id = di.id)
  group by di.request_id
),
discrepancy as (
  select rc.request_id, count(*) as n
  from public.delivery_item_receipts rc
  join public.delivery_items di on di.id = rc.delivery_item_id
  where di.status = 'active'
    and rc.received_quantity < rc.delivered_quantity
    and rc.resolved_at is null
  group by rc.request_id
),
unified as (
  select distinct m.source_request_id as request_id from public.request_merges m
)
select
  r.id,
  'catalogo'::text as tipo,
  r.area::text as area,
  r.health_center_id,
  r.request_number,
  r.request_number::text as request_number_text,
  r.created_at,
  (case
    when un.request_id is not null then 'unified'
    when coalesce(rt.pending, 0) = 0 and coalesce(rt.delivered, 0) > 0 and uc.request_id is null and dc.request_id is null then 'received'
    when coalesce(rt.pending, 0) > 0 and coalesce(rt.delivered, 0) = 0 and r.purchase_requirement_number is not null then 'purchase'
    else public.quantity_status(coalesce(rt.delivered, 0)::integer, coalesce(rt.pending, 0)::integer)
  end)::text as request_status,
  r.purchase_requirement_number::text as purchase_requirement_number,
  coalesce(uc.n, 0)::bigint as receipt_unconfirmed_count,
  coalesce(dc.n, 0)::bigint as receipt_discrepancy_count,
  coalesce(rt.items_count, 0)::bigint as items_count,
  public.request_search_text(r) as request_search_text
from public.requests r
left join request_totals rt on rt.request_id = r.id
left join unconfirmed uc on uc.request_id = r.id
left join discrepancy dc on dc.request_id = r.id
left join unified un on un.request_id = r.id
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
