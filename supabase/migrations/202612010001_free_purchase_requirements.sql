-- Requerimiento de compra en pedidos libres (igual que en solicitudes de catálogo, 202610210001): el admin
-- anota el número que le dio el sistema de compras. Sin entregas, el pedido queda 'purchase' (En compras)
-- hasta la primera entrega; con entregas parciales se muestra junto a "Entrega parcial". Compras solo ve
-- los pedidos libres que tienen requerimiento (igual que en catálogo).
-- Requiere 202611300002_free_requests.sql, 202611300003_free_request_rpcs.sql, 202611300006_free_signed_notes.sql
-- y 202611300007_solicitudes_unificadas.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.

-- 1. Datos ---------------------------------------------------------------------------------------

-- Sin grant de update: se escribe solo con set_free_purchase_requirement.
alter table public.free_requests add column purchase_requirement_number text
  check (purchase_requirement_number is null or (length(purchase_requirement_number) between 1 and 30 and purchase_requirement_number = btrim(purchase_requirement_number)));
alter table public.free_requests add column purchase_requirement_at timestamptz;
alter table public.free_requests add column purchase_requirement_by uuid references public.profiles(user_id) on delete restrict;
-- Registrado ⇔ tiene número, fecha y autor.
alter table public.free_requests add constraint free_requests_purchase_requirement_consistent check (
  (purchase_requirement_number is null and purchase_requirement_at is null and purchase_requirement_by is null)
  or (purchase_requirement_number is not null and purchase_requirement_at is not null and purchase_requirement_by is not null)
);
create index on public.free_requests (purchase_requirement_number) where purchase_requirement_number is not null;

-- 2. Estado --------------------------------------------------------------------------------------

-- Igual que 202611300002, más 'purchase': sin entregas activas y con requerimiento registrado.
create or replace function public.free_request_status(target_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when r.closed_at is not null then 'closed'
    when not exists (
      select 1 from public.free_request_deliveries d
      where d.free_request_id = r.id and d.voided_at is null
    ) then case when r.purchase_requirement_number is not null then 'purchase' else 'pending' end
    when exists (
      select 1
      from public.free_request_lines l
      left join (
        select dl.free_request_line_id as line_id, sum(dl.delivered_quantity) as qty
        from public.free_request_delivery_lines dl
        join public.free_request_deliveries d on d.id = dl.delivery_id and d.voided_at is null
        group by dl.free_request_line_id
      ) s on s.line_id = l.id
      where l.free_request_id = r.id
        and coalesce(s.qty, 0) < coalesce(l.requested_quantity, 1)
    ) then 'partial'
    when exists (
      select 1
      from public.free_request_delivery_lines dl
      join public.free_request_deliveries d on d.id = dl.delivery_id and d.voided_at is null
      left join public.free_request_line_receipts rc on rc.delivery_line_id = dl.id
      where d.free_request_id = r.id
        and (rc.id is null or rc.difference_reason is not null)
    ) then 'completed'
    else 'received'
  end
  from public.free_requests r
  where r.id = target_id;
$$;

-- 3. Listado y búsqueda --------------------------------------------------------------------------

-- Igual que 202611300007, con el número de requerimiento (la columna ya existía como null).
-- Buscar "req-{número}" encuentra los pedidos libres de ese requerimiento.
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
    coalesce('req-' || f.purchase_requirement_number || ' ', '') ||
    coalesce((select string_agg(l.description, ' ') from public.free_request_lines l where l.free_request_id = f.id), '')
  )
from public.free_requests f;

grant select on public.solicitudes_unificadas to authenticated;

-- 4. Acceso de Compras ---------------------------------------------------------------------------

-- Compras ve un pedido libre solo si tiene requerimiento de compra (igual que los pedidos normales).
drop policy free_requests_select_allowed on public.free_requests;
create policy free_requests_select_allowed on public.free_requests
for select to authenticated
using (
  public.current_app_role() = 'admin'
  or (public.current_app_role() = 'purchasing' and purchase_requirement_number is not null)
  or (public.current_app_role() = 'coordinator' and health_center_id = public.current_health_center_id())
);

-- Trazabilidad: quien registró el requerimiento también figura con nombre en el detalle.
create or replace function public.free_request_actor_names(target_free_request_id uuid)
returns table (user_id uuid, full_name text)
language sql
stable
security definer
set search_path = public
as $$
  with visible as (
    select r.id, r.created_by, r.closed_by, r.purchase_requirement_by
    from public.free_requests r
    where r.id = target_free_request_id
      and (
        public.current_app_role() = 'admin'
        or (public.current_app_role() = 'purchasing' and r.purchase_requirement_number is not null)
        or (public.current_app_role() = 'coordinator' and r.health_center_id = public.current_health_center_id())
      )
  ),
  actors as (
    select created_by as uid from visible
    union select closed_by from visible where closed_by is not null
    union select purchase_requirement_by from visible where purchase_requirement_by is not null
    union select d.delivered_by from public.free_request_deliveries d join visible v on v.id = d.free_request_id
    union select d.voided_by from public.free_request_deliveries d join visible v on v.id = d.free_request_id where d.voided_by is not null
    union select rc.received_by
      from public.free_request_line_receipts rc
      join public.free_request_delivery_lines dl on dl.id = rc.delivery_line_id
      join public.free_request_deliveries d on d.id = dl.delivery_id
      join visible v on v.id = d.free_request_id
    union select o.author_id from public.free_request_observations o join visible v on v.id = o.free_request_id
    union select s.created_by from public.free_request_signed_notes s join visible v on v.id = s.free_request_id
  )
  select p.user_id, p.full_name
  from public.profiles p
  join actors a on a.uid = p.user_id;
$$;

-- 5. RPC -----------------------------------------------------------------------------------------

-- Registra o corrige el número de requerimiento mientras el pedido tenga algo pendiente (sin cerrar).
-- Volver a guardar el mismo número no hace nada.
create or replace function public.set_free_purchase_requirement(target_free_request_id uuid, requirement_number text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.free_requests;
  clean_number text := nullif(btrim(requirement_number), '');
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'sin-permiso';
  end if;
  if clean_number is null or length(clean_number) > 30 then
    raise exception 'requerimiento-invalido';
  end if;

  select * into target from public.free_requests where id = target_free_request_id for update;
  if not found then
    raise exception 'free_not_found';
  end if;
  if public.free_request_status(target_free_request_id) not in ('pending', 'partial', 'purchase') then
    raise exception 'requerimiento-sin-pendiente';
  end if;
  if target.purchase_requirement_number is not distinct from clean_number then
    return;
  end if;

  update public.free_requests
  set purchase_requirement_number = clean_number,
      purchase_requirement_at = now(),
      purchase_requirement_by = auth.uid()
  where id = target_free_request_id;

  perform public.write_audit(
    'free_request_purchase_requirement', 'free_request', target_free_request_id,
    case when target.purchase_requirement_number is null then null
      else jsonb_build_object('purchase_requirement_number', target.purchase_requirement_number) end,
    jsonb_build_object('request_number', target.request_number, 'purchase_requirement_number', clean_number),
    case when target.purchase_requirement_number is null then 'Compras generales: requerimiento de compra registrado'
      else 'Compras generales: requerimiento de compra corregido' end
  );
end;
$$;

revoke execute on function public.set_free_purchase_requirement(uuid, text) from public, anon;
grant execute on function public.set_free_purchase_requirement(uuid, text) to authenticated;

notify pgrst, 'reload schema';
