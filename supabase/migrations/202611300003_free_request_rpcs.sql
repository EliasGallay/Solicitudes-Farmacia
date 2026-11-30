-- Pedido libre, parte 2: escrituras por RPC security definer con auditoría (write_audit).
-- Requiere 202611300002_free_requests.sql. Errores: códigos cortos como mensaje, traducidos en
-- src/lib/free-requests-errors.ts (y feedback.ts).
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.

-- 1. Crear pedido libre (coordinador) ------------------------------------------------------------

create or replace function public.create_free_request(p_comment text, p_lines jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_center uuid := public.current_health_center_id();
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_id uuid;
  v_line jsonb;
  v_position integer := 0;
  v_description text;
  v_quantity_json jsonb;
begin
  if public.current_app_role() is distinct from 'coordinator' or v_center is null then
    raise exception 'free_forbidden';
  end if;
  if v_comment is not null and length(v_comment) > 500 then
    raise exception 'free_invalid_comment';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 50 then
    raise exception 'free_invalid_lines';
  end if;

  insert into public.free_requests (health_center_id, comment, created_by)
  values (v_center, v_comment, auth.uid())
  returning id into v_id;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_position := v_position + 1;
    v_description := nullif(btrim(coalesce(v_line->>'description', '')), '');
    if v_description is null or length(v_description) > 300 then
      raise exception 'free_invalid_line';
    end if;

    v_quantity_json := v_line->'quantity';
    if v_quantity_json is null or jsonb_typeof(v_quantity_json) = 'null' then
      insert into public.free_request_lines (free_request_id, position, description, requested_quantity)
      values (v_id, v_position, v_description, null);
    else
      if jsonb_typeof(v_quantity_json) <> 'number' or (v_quantity_json #>> '{}')::numeric <= 0
        or (v_quantity_json #>> '{}')::numeric >= 100000000 then
        raise exception 'free_invalid_quantity';
      end if;
      insert into public.free_request_lines (free_request_id, position, description, requested_quantity)
      values (v_id, v_position, v_description, round((v_quantity_json #>> '{}')::numeric, 2));
    end if;
  end loop;

  perform public.write_audit('free_request_created', 'free_request', v_id, null,
    jsonb_build_object('health_center_id', v_center, 'lines', v_position), 'Pedido libre creado');

  return v_id;
end;
$$;

-- 2. Registrar entrega (admin) -------------------------------------------------------------------
-- p_lines: [{ "line_id": uuid, "quantity": number }]. Un ítem sin cantidad se entrega completo, una
-- sola vez, y no lleva "quantity". Nunca se supera lo pendiente (sin sobreentrega).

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

  -- Bloqueo del pedido: dos entregas simultáneas no pueden superar el pendiente.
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

    select coalesce(sum(dl.delivered_quantity), 0) into v_delivered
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

-- 3. Confirmar recepción (coordinador del centro) ------------------------------------------------
-- p_lines: [{ "delivery_line_id": uuid, "received_quantity": number, "reason": text }]. Debe cubrir
-- todas las líneas de la entrega, una vez. Si llega menos de lo entregado, el motivo es obligatorio.

create or replace function public.confirm_free_delivery(p_delivery_id uuid, p_lines jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_center uuid := public.current_health_center_id();
  v_delivery public.free_request_deliveries;
  v_delivery_line public.free_request_delivery_lines;
  v_free_line public.free_request_lines;
  v_line jsonb;
  v_received numeric;
  v_reason text;
  v_expected integer;
  v_seen integer := 0;
  v_received_json jsonb;
begin
  if public.current_app_role() is distinct from 'coordinator' or v_center is null then
    raise exception 'free_forbidden';
  end if;

  select d.* into v_delivery
  from public.free_request_deliveries d
  join public.free_requests r on r.id = d.free_request_id
  where d.id = p_delivery_id and r.health_center_id = v_center
  for update of d;
  if not found then
    raise exception 'free_not_found';
  end if;
  if v_delivery.voided_at is not null then
    raise exception 'free_delivery_voided';
  end if;

  if jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'free_invalid_receipt';
  end if;
  select count(*) into v_expected from public.free_request_delivery_lines where delivery_id = p_delivery_id;
  if jsonb_array_length(p_lines) <> v_expected then
    raise exception 'free_invalid_receipt';
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    select * into v_delivery_line from public.free_request_delivery_lines
    where id = (v_line->>'delivery_line_id')::uuid and delivery_id = p_delivery_id;
    if not found then
      raise exception 'free_invalid_receipt';
    end if;
    if exists (select 1 from public.free_request_line_receipts where delivery_line_id = v_delivery_line.id) then
      raise exception 'free_already_confirmed';
    end if;

    select * into v_free_line from public.free_request_lines where id = v_delivery_line.free_request_line_id;
    v_reason := nullif(btrim(coalesce(v_line->>'reason', '')), '');
    v_received_json := v_line->'received_quantity';

    if v_free_line.requested_quantity is null then
      -- Ítem sin cantidad: confirmación simple, sin diferencia posible.
      v_received := null;
      v_reason := null;
    else
      if v_received_json is null or jsonb_typeof(v_received_json) <> 'number' then
        raise exception 'free_invalid_receipt';
      end if;
      v_received := round((v_received_json #>> '{}')::numeric, 2);
      if v_received < 0 or v_received > v_delivery_line.delivered_quantity then
        raise exception 'free_invalid_receipt';
      end if;
      if v_received < v_delivery_line.delivered_quantity then
        if v_reason is null or length(v_reason) > 500 then
          raise exception 'free_difference_reason_required';
        end if;
      else
        v_reason := null;
      end if;
    end if;

    insert into public.free_request_line_receipts (delivery_line_id, received_quantity, difference_reason, received_by)
    values (v_delivery_line.id, v_received, v_reason, auth.uid());
    v_seen := v_seen + 1;
  end loop;

  perform public.write_audit('free_delivery_confirmed', 'free_request_delivery', p_delivery_id, null,
    jsonb_build_object('lines', v_seen), 'Recepción de pedido libre confirmada');
end;
$$;

-- 4. Anular entrega (admin) ----------------------------------------------------------------------
-- Solo si ninguna línea fue confirmada por el centro y el pedido no está cerrado.

create or replace function public.void_free_delivery(p_delivery_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_delivery public.free_request_deliveries;
  v_closed timestamptz;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'free_forbidden';
  end if;
  if v_reason is null or length(v_reason) > 500 then
    raise exception 'free_reason_required';
  end if;

  select * into v_delivery from public.free_request_deliveries where id = p_delivery_id for update;
  if not found then
    raise exception 'free_not_found';
  end if;
  if v_delivery.voided_at is not null then
    raise exception 'free_delivery_voided';
  end if;

  select closed_at into v_closed from public.free_requests where id = v_delivery.free_request_id for update;
  if v_closed is not null then
    raise exception 'free_closed';
  end if;

  if exists (
    select 1 from public.free_request_delivery_lines dl
    join public.free_request_line_receipts rc on rc.delivery_line_id = dl.id
    where dl.delivery_id = p_delivery_id
  ) then
    raise exception 'free_already_confirmed';
  end if;

  update public.free_request_deliveries set
    voided_at = now(),
    voided_by = auth.uid(),
    void_reason = v_reason
  where id = p_delivery_id;

  perform public.write_audit('free_delivery_voided', 'free_request_delivery', p_delivery_id,
    jsonb_build_object('free_request_id', v_delivery.free_request_id), null, v_reason);
end;
$$;

-- 5. Cerrar pedido (admin) -----------------------------------------------------------------------
-- Cierra lo que queda pendiente, con motivo. Un pedido cerrado no admite más entregas.

create or replace function public.close_free_request(p_free_request_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_request public.free_requests;
  v_status text;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'free_forbidden';
  end if;
  if v_reason is null or length(v_reason) > 500 then
    raise exception 'free_reason_required';
  end if;

  select * into v_request from public.free_requests where id = p_free_request_id for update;
  if not found then
    raise exception 'free_not_found';
  end if;
  if v_request.closed_at is not null then
    raise exception 'free_already_closed';
  end if;

  v_status := public.free_request_status(p_free_request_id);
  if v_status = 'received' then
    raise exception 'free_nothing_pending';
  end if;

  update public.free_requests set
    closed_at = now(),
    closed_by = auth.uid(),
    close_reason = v_reason
  where id = p_free_request_id;

  perform public.write_audit('free_request_closed', 'free_request', p_free_request_id,
    jsonb_build_object('status', v_status), jsonb_build_object('status', 'closed'), v_reason);
end;
$$;

-- 6. Observaciones (admin, compras o coordinador del centro) -------------------------------------

create or replace function public.add_free_request_observation(p_free_request_id uuid, p_text text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_body text := nullif(btrim(coalesce(p_text, '')), '');
  v_center uuid;
begin
  if v_body is null or length(v_body) > 500 then
    raise exception 'free_observation_invalid';
  end if;

  select health_center_id into v_center from public.free_requests where id = p_free_request_id;
  if not found then
    raise exception 'free_not_found';
  end if;

  if public.current_app_role() = 'admin' or public.current_app_role() = 'purchasing'
    or (public.current_app_role() = 'coordinator' and v_center = public.current_health_center_id()) then
    insert into public.free_request_observations (free_request_id, body, author_id)
    values (p_free_request_id, v_body, auth.uid());
  else
    raise exception 'free_forbidden';
  end if;
end;
$$;

-- 7. Permisos: solo authenticated, nunca anon ni public -------------------------------------------

revoke execute on function public.create_free_request(text, jsonb) from public, anon;
revoke execute on function public.register_free_delivery(uuid, jsonb, text) from public, anon;
revoke execute on function public.confirm_free_delivery(uuid, jsonb) from public, anon;
revoke execute on function public.void_free_delivery(uuid, text) from public, anon;
revoke execute on function public.close_free_request(uuid, text) from public, anon;
revoke execute on function public.add_free_request_observation(uuid, text) from public, anon;

grant execute on function public.create_free_request(text, jsonb) to authenticated;
grant execute on function public.register_free_delivery(uuid, jsonb, text) to authenticated;
grant execute on function public.confirm_free_delivery(uuid, jsonb) to authenticated;
grant execute on function public.void_free_delivery(uuid, text) to authenticated;
grant execute on function public.close_free_request(uuid, text) to authenticated;
grant execute on function public.add_free_request_observation(uuid, text) to authenticated;

-- 8. Estados para listados -----------------------------------------------------------------------
-- Un solo viaje para todo el listado. Es security invoker: solo devuelve los pedidos que la RLS deja ver.

create or replace function public.free_request_statuses()
returns table (id uuid, status text)
language sql
stable
security invoker
set search_path = public
as $$
  select r.id, public.free_request_status(r.id)
  from public.free_requests r;
$$;

revoke execute on function public.free_request_statuses() from public, anon;
grant execute on function public.free_request_statuses() to authenticated;
