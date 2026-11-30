-- Notificaciones de compras generales y de los coordinadores (ver docs/plans/diseno-pedido-libre-coordinador.md).
-- Requiere 202610080001_notifications.sql, 202610280002_fleet_notifications.sql, 202611300002_free_requests.sql
-- y 202611300003_free_request_rpcs.sql. Aplicar únicamente en el proyecto remoto de desarrollo revisado.
--
-- - Un pedido de compras generales se notifica al admin y al coordinador de su centro (no a quien hizo la acción).
-- - Los pedidos normales ahora también avisan al coordinador de su centro, con la misma regla de rubro que el solicitante.

-- 1. Tabla: una notificación apunta a una solicitud de catálogo, de Movilidad o de compras generales.
alter table public.notifications add column free_request_id uuid references public.free_requests(id) on delete restrict;
alter table public.notifications drop constraint notifications_one_request;
alter table public.notifications add constraint notifications_one_request check (num_nonnulls(request_id, vehicle_request_id, free_request_id) = 1);

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'request.created', 'request.cancelled', 'delivery.registered', 'delivery.voided',
  'items.closed', 'delivery.received', 'receipt.difference', 'receipt.resolved',
  'vehicle_request.created', 'vehicle_request.purchase_requirement', 'vehicle_request.completed', 'vehicle_request.cancelled',
  'free_request.created', 'free_request.closed', 'free_request.delivery_registered', 'free_request.delivery_voided',
  'free_request.received', 'free_request.receipt_difference'
));

-- 2. Generación para compras generales ---------------------------------------------------------------

create or replace function public.notify_free_request_audit(event public.audit_events)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target_free_request_id uuid;
  target_center_id uuid;
  notification_kind text;
  has_difference boolean := false;
  delivery_id uuid := null;
begin
  if event.entity_type = 'free_request' then
    target_free_request_id := event.entity_id;
  elsif event.entity_type = 'free_request_delivery' then
    select d.free_request_id into target_free_request_id from public.free_request_deliveries d where d.id = event.entity_id;
  end if;
  if target_free_request_id is null then
    return;
  end if;

  case event.action
    when 'free_request_created' then notification_kind := 'free_request.created';
    when 'free_request_closed' then notification_kind := 'free_request.closed';
    when 'free_request_delivery_registered' then notification_kind := 'free_request.delivery_registered';
    when 'free_delivery_voided' then notification_kind := 'free_request.delivery_voided';
    when 'free_delivery_confirmed' then
      -- Con diferencia si alguna línea de esta recepción quedó con motivo.
      select exists (
        select 1
        from public.free_request_line_receipts rc
        join public.free_request_delivery_lines dl on dl.id = rc.delivery_line_id
        where dl.delivery_id = event.entity_id and rc.difference_reason is not null
      ) into has_difference;
      notification_kind := case when has_difference then 'free_request.receipt_difference' else 'free_request.received' end;
    else
      return;
  end case;

  select r.health_center_id into target_center_id from public.free_requests r where r.id = target_free_request_id;

  insert into public.notifications (recipient_id, kind, free_request_id, delivery_id, actor_id, audit_event_id)
  select p.user_id, notification_kind, target_free_request_id, delivery_id, event.actor_id, event.id
  from public.profiles p
  where p.active
    and p.user_id <> event.actor_id
    and (
      p.role = 'admin'
      or (p.role = 'coordinator' and p.health_center_id = target_center_id)
    )
  on conflict (audit_event_id, recipient_id) do nothing;
end;
$$;

revoke execute on function public.notify_free_request_audit(public.audit_events) from public, anon, authenticated;

-- 3. Disparador: compras generales va por su propia rama; catálogo y Movilidad siguen igual, salvo que el
--    coordinador del centro también recibe los avisos de sus pedidos normales.

create or replace function public.notify_from_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target_request public.requests;
  target_request_id uuid;
  target_delivery_id uuid;
  notification_kind text;
begin
  if new.entity_type in ('free_request', 'free_request_delivery') then
    perform public.notify_free_request_audit(new);
    return new;
  end if;

  if new.entity_type = 'vehicle_request' then
    if new.action not in ('vehicle_request.created', 'vehicle_request.purchase_requirement', 'vehicle_request.completed', 'vehicle_request.cancelled') then
      return new;
    end if;
    insert into public.notifications (recipient_id, kind, vehicle_request_id, actor_id, audit_event_id)
    select p.user_id, new.action, new.entity_id, new.actor_id, new.id
    from public.profiles p
    where p.active
      and p.user_id <> new.actor_id
      and (
        p.role = 'admin'
        or (p.role = 'requester' and exists (select 1 from public.profile_areas pa where pa.user_id = p.user_id and pa.area = 'fleet'))
      )
    on conflict (audit_event_id, recipient_id) do nothing;
    return new;
  end if;

  if new.entity_type = 'request' then
    target_request_id := new.entity_id;
  elsif new.entity_type = 'delivery' then
    target_delivery_id := new.entity_id;
    target_request_id := (new.after_data->>'request_id')::uuid;
  end if;
  if target_request_id is null then
    return new;
  end if;

  case new.action
    when 'request.created', 'request.cancelled', 'delivery.registered', 'delivery.voided', 'items.closed', 'receipt.resolved' then
      notification_kind := new.action;
    when 'delivery.received' then
      notification_kind := case when exists (
        select 1
        from jsonb_array_elements(coalesce(new.after_data->'lines', '[]'::jsonb)) line
        join public.delivery_item_receipts r on r.delivery_item_id = (line->>'delivery_item_id')::uuid
        where r.received_quantity < r.delivered_quantity
      ) then 'receipt.difference' else 'delivery.received' end;
    else
      return new;
  end case;

  select * into target_request from public.requests where id = target_request_id;
  if not found then
    return new;
  end if;

  insert into public.notifications (recipient_id, kind, request_id, delivery_id, actor_id, audit_event_id)
  select p.user_id, notification_kind, target_request_id, target_delivery_id, new.actor_id, new.id
  from public.profiles p
  where p.active
    and p.user_id <> new.actor_id
    and (
      p.role = 'admin'
      or (
        p.role in ('requester', 'coordinator')
        and p.health_center_id = target_request.health_center_id
        and exists (select 1 from public.profile_areas pa where pa.user_id = p.user_id and pa.area = target_request.area)
      )
    )
  on conflict (audit_event_id, recipient_id) do nothing;

  return new;
end;
$$;

revoke execute on function public.notify_from_audit() from public, anon, authenticated;
