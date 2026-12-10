-- Verificación de 202612100003_solicitudes_unificadas_conjunto.sql (solo lectura).
-- Compara la vista de conjunto contra las funciones por fila que siguen existiendo en la base.
-- Resultado esperado: las tres cifras en 0. Si alguna no da 0, no aplicar a producción.
-- Ejecutar en el SQL Editor del proyecto de desarrollo.

-- 1. Estado de cada solicitud (request_status) contra la función request_status(requests).
select count(*) as diferencias_estado
from public.solicitudes_unificadas v
join public.requests r on r.id = v.id
where v.request_status is distinct from public.request_status(r);

-- 2. Conteos de recepción contra receipt_unconfirmed_count(requests) y receipt_discrepancy_count(requests).
select count(*) as diferencias_recepcion
from public.solicitudes_unificadas v
join public.requests r on r.id = v.id
where v.receipt_unconfirmed_count is distinct from public.receipt_unconfirmed_count(r)
   or v.receipt_discrepancy_count is distinct from public.receipt_discrepancy_count(r);

-- 3. Cantidad de líneas por solicitud.
select count(*) as diferencias_lineas
from public.solicitudes_unificadas v
join public.requests r on r.id = v.id
where v.items_count is distinct from (select count(*) from public.request_items ri where ri.request_id = r.id);
