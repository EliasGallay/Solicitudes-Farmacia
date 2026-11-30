-- Coordinador de centro, parte 3: confirma recepciones y cancela pedidos normales de su centro, igual que
-- el solicitante (mismo centro y mismos rubros; la base lo verifica con health_center_id y has_area).
-- Recrea cancel_request y confirm_receipt con el rol ampliado. Cuerpos copiados de sus últimas definiciones
-- (202610020001_request_management.sql y 202610190001_wrong_product_receipts.sql); solo cambia la línea del rol.
-- Requiere 202611300001_coordinator_role.sql. Aplicar únicamente en el proyecto remoto de desarrollo revisado.

create or replace function public.cancel_request(target_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.requests;
begin
  if public.current_app_role() is distinct from 'requester' and public.current_app_role() is distinct from 'coordinator' then
    raise exception 'sin-permiso';
  end if;

  target := public.lock_request(target_request_id);
  if target.health_center_id is distinct from public.current_health_center_id() or not public.has_area(target.area) then
    raise exception 'solicitud-invalida';
  end if;

  if exists (
    select 1 from public.delivery_items di
    where di.request_id = target_request_id and di.status = 'active'
  ) then
    raise exception 'con-entregas';
  end if;

  perform public.apply_closures(target_request_id, null, 'cancelada', null);
end;
$$;

create or replace function public.confirm_receipt(target_request_id uuid, receipt_lines jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.requests;
  line jsonb;
  line_id uuid;
  received integer;
  wrong boolean;
  line_comment text;
  delivered_line public.delivery_items;
  before_quantities jsonb;
  confirmed integer := 0;
begin
  if public.current_app_role() is distinct from 'requester' and public.current_app_role() is distinct from 'coordinator' then
    raise exception 'sin-permiso';
  end if;

  target := public.lock_request(target_request_id);
  if target.health_center_id is distinct from public.current_health_center_id() or not public.has_area(target.area) then
    raise exception 'solicitud-invalida';
  end if;
  if receipt_lines is null or jsonb_typeof(receipt_lines) <> 'array' or jsonb_array_length(receipt_lines) = 0 then
    raise exception 'recepcion-vacia';
  end if;

  before_quantities := public.request_quantities(target_request_id);

  for line in select * from jsonb_array_elements(receipt_lines)
  loop
    begin
      line_id := (line->>'delivery_item_id')::uuid;
      received := (line->>'received_quantity')::integer;
      wrong := coalesce((line->>'wrong_product')::boolean, false);
    exception when others then
      raise exception 'cantidad-invalida';
    end;
    line_comment := nullif(btrim(line->>'comment'), '');

    select * into delivered_line from public.delivery_items where id = line_id and request_id = target_request_id;
    if not found then
      raise exception 'item-invalido';
    end if;
    if delivered_line.status <> 'active' then
      raise exception 'entrega-anulada';
    end if;
    if exists (select 1 from public.delivery_item_receipts where delivery_item_id = line_id) then
      raise exception 'ya-confirmado';
    end if;
    if received is null or received < 0 or received > delivered_line.current_quantity then
      raise exception 'cantidad-invalida';
    end if;
    -- Producto equivocado: no llegó nada de lo entregado.
    if wrong and received <> 0 then
      raise exception 'cantidad-invalida';
    end if;
    if received < delivered_line.current_quantity and line_comment is null then
      raise exception 'comentario-requerido';
    end if;
    if line_comment is not null and length(line_comment) > 500 then
      raise exception 'nota-larga';
    end if;

    insert into public.delivery_item_receipts (request_id, delivery_item_id, delivered_quantity, received_quantity, comment, wrong_product, created_by)
    values (target_request_id, line_id, delivered_line.current_quantity, received, line_comment, wrong, auth.uid());
    confirmed := confirmed + 1;
  end loop;

  perform public.write_audit(
    'delivery.received', 'request', target_request_id, before_quantities,
    jsonb_build_object('lines', receipt_lines, 'items', public.request_quantities(target_request_id)),
    'Recepción confirmada'
  );
  return confirmed;
end;
$$;
