-- Pedido libre: cerrar productos de a uno y cancelar el pedido (paridad con solicitudes normales).
-- Cancelar cierra el pedido con motivo 'cancelada', igual que catálogo (apply_closures con 'cancelada').
-- Requiere 202612010001_free_purchase_requirements.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.

-- 1. Datos ---------------------------------------------------------------------------------------

-- Cierre por producto: el resto pedido de esa línea se da por cerrado (sin entregar, con motivo).
alter table public.free_request_lines add column closed_at timestamptz;
alter table public.free_request_lines add column closed_by uuid references public.profiles(user_id) on delete restrict;
alter table public.free_request_lines add column close_reason text
  check (close_reason is null or (length(close_reason) between 1 and 500 and close_reason = btrim(close_reason)));
alter table public.free_request_lines add constraint free_request_lines_closed_consistent check (
  (closed_at is null and closed_by is null and close_reason is null)
  or (closed_at is not null and closed_by is not null and close_reason is not null)
);

-- 2. Estado --------------------------------------------------------------------------------------

-- Igual que 202612010001, más las líneas cerradas: una línea cerrada no cuenta como pendiente, y
-- cuando todas las líneas están cerradas el pedido queda 'closed'.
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

-- 3. Entregas sobre líneas cerradas --------------------------------------------------------------

-- Ninguna entrega puede registrarse sobre un producto cerrado. Va por trigger para no reescribir
-- register_free_delivery: la transacción entera se revierte.
create or replace function public.free_delivery_line_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.free_request_lines l where l.id = new.free_request_line_id and l.closed_at is not null) then
    raise exception 'free_line_closed';
  end if;
  return new;
end;
$$;

create trigger free_request_delivery_lines_closed_guard
before insert on public.free_request_delivery_lines
for each row execute function public.free_delivery_line_guard();

-- 4. RPC: cerrar productos -----------------------------------------------------------------------

-- Cierra las líneas elegidas (solo las que tienen pendiente). Admin, con motivo obligatorio.
create or replace function public.close_free_request_lines(p_free_request_id uuid, p_line_ids uuid[], p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_request public.free_requests;
  v_line public.free_request_lines;
  v_line_id uuid;
  v_delivered numeric;
  v_count integer := 0;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'free_forbidden';
  end if;
  if v_reason is null or length(v_reason) > 500 then
    raise exception 'free_reason_required';
  end if;
  if p_line_ids is null or cardinality(p_line_ids) = 0 then
    raise exception 'free_invalid_lines';
  end if;

  select * into v_request from public.free_requests where id = p_free_request_id for update;
  if not found then
    raise exception 'free_not_found';
  end if;
  if v_request.closed_at is not null then
    raise exception 'free_already_closed';
  end if;

  foreach v_line_id in array p_line_ids loop
    select * into v_line from public.free_request_lines
    where id = v_line_id and free_request_id = p_free_request_id
    for update;
    if not found or v_line.closed_at is not null then
      raise exception 'free_invalid_line';
    end if;

    select coalesce(sum(dl.delivered_quantity), 0) into v_delivered
    from public.free_request_delivery_lines dl
    join public.free_request_deliveries d on d.id = dl.delivery_id and d.voided_at is null
    where dl.free_request_line_id = v_line_id;

    if coalesce(v_line.requested_quantity, 1) - v_delivered <= 0 then
      raise exception 'free_no_pending';
    end if;

    update public.free_request_lines
    set closed_at = now(), closed_by = auth.uid(), close_reason = v_reason
    where id = v_line_id;
    v_count := v_count + 1;
  end loop;

  perform public.write_audit('free_lines_closed', 'free_request', p_free_request_id, null,
    jsonb_build_object('lines', v_count), v_reason);
end;
$$;

revoke execute on function public.close_free_request_lines(uuid, uuid[], text) from public, anon;
grant execute on function public.close_free_request_lines(uuid, uuid[], text) to authenticated;

-- 5. RPC: cancelar -------------------------------------------------------------------------------

-- Cancela el pedido sin entregas activas: admin, o coordinador de su centro. Queda cerrado con motivo
-- 'cancelada', como en catálogo.
create or replace function public.cancel_free_request(p_free_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.free_requests;
  v_status_before text;
begin
  if public.current_app_role() not in ('admin', 'coordinator') then
    raise exception 'free_forbidden';
  end if;

  select * into v_request from public.free_requests where id = p_free_request_id for update;
  if not found then
    raise exception 'free_not_found';
  end if;
  if public.current_app_role() = 'coordinator' and v_request.health_center_id is distinct from public.current_health_center_id() then
    raise exception 'free_forbidden';
  end if;
  if v_request.closed_at is not null then
    raise exception 'free_already_closed';
  end if;
  if exists (
    select 1 from public.free_request_deliveries d
    where d.free_request_id = p_free_request_id and d.voided_at is null
  ) then
    raise exception 'free_has_deliveries';
  end if;

  v_status_before := public.free_request_status(p_free_request_id);

  update public.free_requests
  set closed_at = now(), closed_by = auth.uid(), close_reason = 'cancelada'
  where id = p_free_request_id;

  perform public.write_audit('free_request_cancelled', 'free_request', p_free_request_id,
    jsonb_build_object('status', v_status_before),
    jsonb_build_object('status', 'closed'), 'Pedido cancelado');
end;
$$;

revoke execute on function public.cancel_free_request(uuid) from public, anon;
grant execute on function public.cancel_free_request(uuid) to authenticated;

notify pgrst, 'reload schema';
