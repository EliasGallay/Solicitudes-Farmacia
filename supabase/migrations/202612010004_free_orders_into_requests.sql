-- Pedido único, paso 1: los pedidos libres pasan a requests (rubro compras_generales) con sus líneas de
-- texto libre en request_items. Conserva ids y números (19, 20, 21, ...). Las tablas free_* no se borran:
-- quedan como respaldo.
-- Requiere 202612010001, 202612010002 y 202612010003 aplicadas (columnas de requerimiento y cierre).
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado, con respaldo previo.
--
-- Guardas: si hay algo fuera de lo esperado, la migración se corta sin cambiar nada:
--   pedidos libres cerrados o cancelados, entregas, líneas cerradas, cantidades nulas o fraccionarias.
-- Es repetible: lo que ya está migrado (mismo id) se saltea.

begin;

-- 1. request_items admite texto libre ------------------------------------------------------------

alter table public.request_items alter column product_id drop not null;
alter table public.request_items add column description text
  check (description is null or (length(description) between 1 and 300 and description = btrim(description)));
alter table public.request_items add constraint request_items_product_or_description check (
  product_id is not null or description is not null
);

-- La validación de rubro solo aplica a productos de catálogo: una línea libre no tiene producto que comparar.
-- Misma regla que antes; solo cambia el caso sin producto.
create or replace function public.check_request_item_area()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.product_id is null then
    return new;
  end if;
  if not exists (
    select 1
    from public.requests r
    join public.products p on p.area = r.area
    where r.id = new.request_id and p.id = new.product_id
  ) then
    raise exception 'El producto no pertenece al rubro de la solicitud';
  end if;
  return new;
end;
$$;

-- 2. Búsqueda: las líneas de texto libre también se encuentran ----------------------------------

-- Igual que 202610210001, con left join: sin producto, se busca por la descripción.
create or replace function public.request_search_text(request public.requests)
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select public.normalize_search(
    'sol-' || request.request_number || ' ' ||
    coalesce('req-' || request.purchase_requirement_number || ' ', '') ||
    coalesce((
      select string_agg(coalesce(p.name || ' ' || p.presentation, ri.description), ' ')
      from public.request_items ri
      left join public.products p on p.id = ri.product_id
      where ri.request_id = request.id
    ), '')
  );
$$;

-- 3. Datos -------------------------------------------------------------------------------------------

do $$
declare
  v_seq text := pg_get_serial_sequence('public.requests', 'request_number');
begin
  if exists (select 1 from public.free_requests where closed_at is not null) then
    raise exception 'migracion-abortada: hay pedidos libres cerrados o cancelados';
  end if;
  if exists (select 1 from public.free_request_deliveries) then
    raise exception 'migracion-abortada: hay entregas de pedidos libres';
  end if;
  if exists (select 1 from public.free_request_lines where closed_at is not null) then
    raise exception 'migracion-abortada: hay productos cerrados en pedidos libres';
  end if;
  if exists (
    select 1 from public.free_request_lines
    where requested_quantity is null or requested_quantity <> trunc(requested_quantity) or requested_quantity <= 0
  ) then
    raise exception 'migracion-abortada: hay cantidades nulas, fraccionarias o no positivas';
  end if;

  -- Pedidos: mismo id y mismo número. El número lo asigna la identity, así que se fuerza el valor.
  -- El trigger de auditoría de alta se pausa: la auditoría original de estos pedidos ya está en audit_events
  -- (mismos ids), y en una migración no hay usuario de sesión que registrar como actor.
  alter table public.requests disable trigger requests_audit_created;
  insert into public.requests (id, health_center_id, created_by, created_at, request_number, area, observations,
    purchase_requirement_number, purchase_requirement_at, purchase_requirement_by)
  overriding system value
  select f.id, f.health_center_id, f.created_by, f.created_at, f.request_number, 'compras_generales', f.comment,
    f.purchase_requirement_number, f.purchase_requirement_at, f.purchase_requirement_by
  from public.free_requests f
  where not exists (select 1 from public.requests r where r.id = f.id);
  alter table public.requests enable trigger requests_audit_created;

  -- Líneas: mismo id, sin producto de catálogo, con su descripción y cantidad.
  insert into public.request_items (id, request_id, product_id, description, requested_quantity, closed_quantity)
  select l.id, l.free_request_id, null, l.description, l.requested_quantity::integer, 0
  from public.free_request_lines l
  where not exists (select 1 from public.request_items ri where ri.id = l.id);

  -- La secuencia de números sigue después del último número migrado.
  perform setval(v_seq, (select max(request_number) from public.requests));

  raise notice 'pedidos libres migrados: % pedidos, % líneas',
    (select count(*) from public.free_requests),
    (select count(*) from public.free_request_lines);
end $$;

commit;

notify pgrst, 'reload schema';
