-- Pedidos de compra general como solicitudes más de la lista de Solicitudes: mismo número (#SOL-n) y una
-- vista que junta solicitudes de catálogo y pedidos libres con las mismas columnas que lee el listado.
-- Requiere 202611300002_free_requests.sql, 202611300003_free_request_rpcs.sql y las funciones de búsqueda de
-- 202610210001_purchase_requirements.sql (request_search_text) y 202609240006_search.sql (normalize_search).
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.
--
-- Reglas:
-- - El número de un pedido libre sale de la misma secuencia que el de las solicitudes: no se repite nunca.
-- - La vista usa security_invoker: cada fila la ve quien ve la tabla de origen (misma RLS que antes).
-- - Los pedidos libres no tienen rubro (area = 'compras_generales'): no aparecen al filtrar por rubro.

-- 1. Número compartido ---------------------------------------------------------------------------

do $$
declare
  seq text := pg_get_serial_sequence('public.requests', 'request_number');
begin
  alter table public.free_requests add column if not exists request_number bigint;
  execute format('update public.free_requests set request_number = nextval(%L) where request_number is null', seq);
  execute format('alter table public.free_requests alter column request_number set default nextval(%L)', seq);
  alter table public.free_requests alter column request_number set not null;
end $$;

alter table public.free_requests add constraint free_requests_request_number_key unique (request_number);

-- 2. Vista unificada -----------------------------------------------------------------------------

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
  null::text,
  -- Ítems entregados y todavía sin confirmar por el centro.
  (select count(*)
     from public.free_request_delivery_lines dl
     join public.free_request_deliveries d on d.id = dl.delivery_id and d.voided_at is null
    where d.free_request_id = f.id
      and not exists (select 1 from public.free_request_line_receipts rc where rc.delivery_line_id = dl.id)),
  -- Recepciones con diferencia sin resolver.
  (select count(*)
     from public.free_request_line_receipts rc
     join public.free_request_delivery_lines dl on dl.id = rc.delivery_line_id
     join public.free_request_deliveries d on d.id = dl.delivery_id
    where d.free_request_id = f.id and rc.difference_reason is not null),
  (select count(*) from public.free_request_lines l where l.free_request_id = f.id),
  public.normalize_search(
    'sol-' || f.request_number || ' ' ||
    coalesce((select string_agg(l.description, ' ') from public.free_request_lines l where l.free_request_id = f.id), '')
  )
from public.free_requests f;

-- Columna "tipo" para el filtro del listado: 'catalogo' o 'compras'.
grant select on public.solicitudes_unificadas to authenticated;
