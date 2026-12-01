-- Pedido libre: resolver diferencias de recepción y anular cierres de producto (paridad con catálogo).
-- «Volver a pendiente» (reenviar): las unidades que faltaron vuelven al pendiente de la línea.
-- «Cerrar faltante» (cerrar): las unidades que faltaron quedan cerradas y no se reenvían.
-- Requiere 202612010002_free_line_close_and_cancel.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.

-- 1. Datos ---------------------------------------------------------------------------------------

-- Resolución de una diferencia de recepción. Sin grant de update: se escribe solo con la RPC.
alter table public.free_request_line_receipts add column resolution text
  check (resolution is null or resolution in ('reenviar', 'cerrar'));
alter table public.free_request_line_receipts add column resolution_note text
  check (resolution_note is null or (length(resolution_note) between 1 and 500 and resolution_note = btrim(resolution_note)));
alter table public.free_request_line_receipts add column resolved_at timestamptz;
alter table public.free_request_line_receipts add column resolved_by uuid references public.profiles(user_id) on delete restrict;
-- Solo una diferencia puede resolverse, y resuelta ⇔ tiene resolución, fecha y autor.
alter table public.free_request_line_receipts add constraint free_receipts_resolution_consistent check (
  (resolution is null and resolved_at is null and resolved_by is null)
  or (resolution is not null and resolved_at is not null and resolved_by is not null and difference_reason is not null)
);

-- Anulación de un cierre de producto: queda registrada para el historial.
alter table public.free_request_lines add column closure_voided_at timestamptz;
alter table public.free_request_lines add column closure_voided_by uuid references public.profiles(user_id) on delete restrict;
alter table public.free_request_lines add column closure_void_reason text
  check (closure_void_reason is null or (length(closure_void_reason) between 1 and 500 and closure_void_reason = btrim(closure_void_reason)));
alter table public.free_request_lines add constraint free_request_lines_closure_void_consistent check (
  (closure_voided_at is null and closure_voided_by is null and closure_void_reason is null)
  or (closure_voided_at is not null and closure_voided_by is not null and closure_void_reason is not null)
);

-- 2. Unidades que volvieron al pendiente ---------------------------------------------------------

-- Suma de lo que faltó y se resolvió con «reenviar», en entregas activas. Se resta de lo entregado:
-- esas unidades vuelven a estar pendientes.
create or replace function public.free_line_returned_quantity(target_line_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(dl.delivered_quantity - rc.received_quantity), 0)
  from public.free_request_delivery_lines dl
  join public.free_request_deliveries d on d.id = dl.delivery_id and d.voided_at is null
  join public.free_request_line_receipts rc on rc.delivery_line_id = dl.id
  where dl.free_request_line_id = target_line_id
    and rc.resolution = 'reenviar'
    and rc.received_quantity is not null;
$$;

revoke execute on function public.free_line_returned_quantity(uuid) from public, anon;
grant execute on function public.free_line_returned_quantity(uuid) to authenticated;

-- 3. Estado --------------------------------------------------------------------------------------

-- Igual que 202612010002, con dos cambios: lo que volvió al pendiente cuenta como pendiente, y una
-- diferencia resuelta ya no deja el pedido en 'completed'.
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
      select 1 from public.free_request_lines l where l.free_request_id = r.id and l.closed_at is null
    ) then 'closed'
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
        and l.closed_at is null
        and coalesce(s.qty, 0) - public.free_line_returned_quantity(l.id) < coalesce(l.requested_quantity, 1)
    ) then 'partial'
    when exists (
      select 1
      from public.free_request_delivery_lines dl
      join public.free_request_deliveries d on d.id = dl.delivery_id and d.voided_at is null
      left join public.free_request_line_receipts rc on rc.delivery_line_id = dl.id
      where d.free_request_id = r.id
        and (rc.id is null or (rc.difference_reason is not null and rc.resolution is null))
    ) then 'completed'
    else 'received'
  end
  from public.free_requests r
  where r.id = target_id;
$$;

-- 4. Listado: diferencias abiertas --------------------------------------------------------------

-- Igual que 202612010001, pero el contador de diferencias solo cuenta las que no se resolvieron.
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
    where d.free_request_id = f.id and rc.difference_reason is not null and rc.resolution is null),
  (select count(*) from public.free_request_lines l where l.free_request_id = f.id),
  public.normalize_search(
    'sol-' || f.request_number || ' ' ||
    coalesce('req-' || f.purchase_requirement_number || ' ', '') ||
    coalesce((select string_agg(l.description, ' ') from public.free_request_lines l where l.free_request_id = f.id), '')
  )
from public.free_requests f;

grant select on public.solicitudes_unificadas to authenticated;

-- 5. Entregas: lo que volvió al pendiente cuenta como disponible ---------------------------------

-- Igual que 202612010002, pero el tope de entrega descuenta lo que volvió al pendiente (las unidades
-- reenviadas se pueden volver a entregar). Trigger de línea cerrada se mantiene.
create or replace function public.register_free_delivery(p_free_request_id uuid, p_lines jsonb, p_comment text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.free_requests;
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_delivery_id uuid;
  v_line jsonb;
  v_line_id uuid;
  v_line_row public.free_request_lines;
  v_delivered numeric;
  v_quantity_json jsonb;
  v_quantity numeric;
  v_count integer := 0;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'free_forbidden';
  end if;
  if v_comment is not null and length(v_comment) > 500 then
    raise exception 'free_invalid_comment';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'free_empty_delivery';
  end if;

  select * into v_request from public.free_requests where id = p_free_request_id for update;
  if not found then
    raise exception 'free_not_found';
  end if;
  if v_request.closed_at is not null then
    raise exception 'free_closed';
  end if;

  insert into public.free_request_deliveries (free_request_id, delivered_by, comment)
  values (p_free_request_id, auth.uid(), v_comment)
  returning id into v_delivery_id;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_line_id := (v_line->>'line_id')::uuid;
    select * into v_line_row from public.free_request_lines
    where id = v_line_id and free_request_id = p_free_request_id;
    if not found then
      raise exception 'free_invalid_line';
    end if;

    select coalesce(sum(dl.delivered_quantity), 0) - public.free_line_returned_quantity(v_line_id) into v_delivered
    from public.free_request_delivery_lines dl
    join public.free_request_deliveries d on d.id = dl.delivery_id and d.voided_at is null
    where dl.free_request_line_id = v_line_id;

    v_quantity_json := v_line->'quantity';
    if v_line_row.requested_quantity is null then
      -- Ítem completo: una sola entrega, cantidad 1.
      if v_delivered > 0 then
        raise exception 'free_no_pending';
      end if;
      v_quantity := 1;
    else
      if v_quantity_json is null or jsonb_typeof(v_quantity_json) <> 'number' then
        raise exception 'free_invalid_quantity';
      end if;
      v_quantity := round((v_quantity_json #>> '{}')::numeric, 2);
      if v_quantity <= 0 then
        raise exception 'free_invalid_quantity';
      end if;
      if v_quantity > v_line_row.requested_quantity - v_delivered then
        raise exception 'free_over_delivery';
      end if;
    end if;

    insert into public.free_request_delivery_lines (delivery_id, free_request_line_id, delivered_quantity)
    values (v_delivery_id, v_line_id, v_quantity);
    v_count := v_count + 1;
  end loop;

  perform public.write_audit('free_request_delivery_registered', 'free_request_delivery', v_delivery_id, null,
    jsonb_build_object('free_request_id', p_free_request_id, 'lines', v_count), 'Entrega de pedido libre registrada');

  return v_delivery_id;
end;
$$;

-- 6. RPC: resolver una diferencia de recepción ---------------------------------------------------

-- «reenviar»: las unidades que faltaron vuelven a pendiente. «cerrar»: quedan cerradas, no se reenvían.
create or replace function public.resolve_free_receipt_difference(p_receipt_id uuid, p_resolution text, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_receipt public.free_request_line_receipts;
  v_free_request_id uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'free_forbidden';
  end if;
  if p_resolution not in ('reenviar', 'cerrar') then
    raise exception 'free_invalid_resolution';
  end if;
  if v_note is not null and length(v_note) > 500 then
    raise exception 'free_invalid_comment';
  end if;

  select rc.* into v_receipt from public.free_request_line_receipts rc where rc.id = p_receipt_id for update;
  if not found then
    raise exception 'free_not_found';
  end if;
  if v_receipt.difference_reason is null then
    raise exception 'free_no_difference';
  end if;
  if v_receipt.resolution is not null then
    raise exception 'free_difference_resolved';
  end if;

  select d.free_request_id into v_free_request_id
  from public.free_request_delivery_lines dl
  join public.free_request_deliveries d on d.id = dl.delivery_id
  where dl.id = v_receipt.delivery_line_id;

  update public.free_request_line_receipts
  set resolution = p_resolution,
      resolution_note = v_note,
      resolved_at = now(),
      resolved_by = auth.uid()
  where id = p_receipt_id;

  perform public.write_audit('free_receipt_resolved', 'free_request', v_free_request_id,
    null, jsonb_build_object('resolution', p_resolution, 'receipt_id', p_receipt_id),
    'Diferencia de recepción resuelta: ' || case when p_resolution = 'reenviar' then 'volver a pendiente' else 'cerrar faltante' end);
end;
$$;

revoke execute on function public.resolve_free_receipt_difference(uuid, text, text) from public, anon;
grant execute on function public.resolve_free_receipt_difference(uuid, text, text) to authenticated;

-- 7. RPC: anular el cierre de un producto ---------------------------------------------------------

-- Devuelve lo pendiente del producto (solo si el pedido no está cerrado entero ni cancelado).
create or replace function public.void_free_line_closure(p_line_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_line public.free_request_lines;
  v_request public.free_requests;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'free_forbidden';
  end if;
  if v_reason is null or length(v_reason) > 500 then
    raise exception 'free_reason_required';
  end if;

  select * into v_line from public.free_request_lines where id = p_line_id for update;
  if not found then
    raise exception 'free_invalid_line';
  end if;
  select * into v_request from public.free_requests where id = v_line.free_request_id for update;
  if v_request.closed_at is not null then
    raise exception 'free_already_closed';
  end if;
  if v_line.closed_at is null then
    raise exception 'free_invalid_line';
  end if;

  update public.free_request_lines
  set closed_at = null,
      closed_by = null,
      close_reason = null,
      closure_voided_at = now(),
      closure_voided_by = auth.uid(),
      closure_void_reason = v_reason
  where id = p_line_id;

  perform public.write_audit('free_line_closure_voided', 'free_request', v_line.free_request_id,
    jsonb_build_object('line', v_line.description, 'close_reason', v_line.close_reason),
    jsonb_build_object('line', v_line.description), v_reason);
end;
$$;

revoke execute on function public.void_free_line_closure(uuid, text) from public, anon;
grant execute on function public.void_free_line_closure(uuid, text) to authenticated;

-- 8. Nombres de quien resolvió o anuló (trazabilidad del historial).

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
    union select l.closed_by from public.free_request_lines l join visible v on v.id = l.free_request_id where l.closed_by is not null
    union select l.closure_voided_by from public.free_request_lines l join visible v on v.id = l.free_request_id where l.closure_voided_by is not null
    union select d.delivered_by from public.free_request_deliveries d join visible v on v.id = d.free_request_id
    union select d.voided_by from public.free_request_deliveries d join visible v on v.id = d.free_request_id where d.voided_by is not null
    union select rc.received_by
      from public.free_request_line_receipts rc
      join public.free_request_delivery_lines dl on dl.id = rc.delivery_line_id
      join public.free_request_deliveries d on d.id = dl.delivery_id
      join visible v on v.id = d.free_request_id
    union select rc.resolved_by
      from public.free_request_line_receipts rc
      join public.free_request_delivery_lines dl on dl.id = rc.delivery_line_id
      join public.free_request_deliveries d on d.id = dl.delivery_id
      join visible v on v.id = d.free_request_id
      where rc.resolved_by is not null
    union select o.author_id from public.free_request_observations o join visible v on v.id = o.free_request_id
    union select s.created_by from public.free_request_signed_notes s join visible v on v.id = s.free_request_id
  )
  select p.user_id, p.full_name
  from public.profiles p
  join actors a on a.uid = p.user_id;
$$;

revoke execute on function public.free_request_actor_names(uuid) from public, anon;
grant execute on function public.free_request_actor_names(uuid) to authenticated;

notify pgrst, 'reload schema';
