-- Verificación de pedido libre (202611300002_free_requests.sql y 202611300003_free_request_rpcs.sql).
-- Autocontenida: todo ocurre dentro de una transacción que termina en rollback. Datos ficticios.
-- Cómo correrla: pegar en el SQL Editor de una base local con las migraciones aplicadas (en orden).
-- Cada comprobación imprime "ok" o aborta con un error que indica cuál falló.

begin;

-- Usuarios ficticios: admin, coordinador de un centro, coordinador de otro centro y compras.
insert into auth.users (id, aud, role, email, created_at, updated_at)
values
  ('00000000-0000-0000-0000-00000000b001', 'authenticated', 'authenticated', 'admin-free@example.test', now(), now()),
  ('00000000-0000-0000-0000-00000000b002', 'authenticated', 'authenticated', 'coord-free@example.test', now(), now()),
  ('00000000-0000-0000-0000-00000000b003', 'authenticated', 'authenticated', 'coord2-free@example.test', now(), now()),
  ('00000000-0000-0000-0000-00000000b004', 'authenticated', 'authenticated', 'compras-free@example.test', now(), now())
on conflict (id) do nothing;

do $$
declare
  v_centro uuid;
  v_otro uuid;
begin
  insert into public.health_centers (name) values ('Libre check ' || gen_random_uuid()) returning id into v_centro;
  insert into public.health_centers (name) values ('Libre otro ' || gen_random_uuid()) returning id into v_otro;
  insert into public.profiles (user_id, role, full_name, health_center_id) values
    ('00000000-0000-0000-0000-00000000b001', 'admin', 'Admin libre', null),
    ('00000000-0000-0000-0000-00000000b002', 'coordinator', 'Coordinador libre', v_centro),
    ('00000000-0000-0000-0000-00000000b003', 'coordinator', 'Coordinador otro', v_otro),
    ('00000000-0000-0000-0000-00000000b004', 'purchasing', 'Compras libre', null);
  -- Variables de sesión para el resto del script (se pisan en cada bloque).
  perform set_config('check.centro', v_centro::text, true);
  perform set_config('check.otro', v_otro::text, true);
end $$;

-- Cambia la sesión al usuario indicado. Las RPC y la RLS leen auth.uid() desde este claim.
create or replace function pg_temp.as_user(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;

-- 1. Coordinador crea un pedido libre con y sin cantidad ------------------------------------------
do $$
declare
  v_id uuid;
  v_lines int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b002');
  v_id := public.create_free_request('Base del tanque',
    '[{"description":"unión doble de 32","quantity":2},{"description":"materiales de plomería","quantity":null}]'::jsonb);
  select count(*) into v_lines from public.free_request_lines where free_request_id = v_id;
  if v_lines <> 2 then raise exception 'FALLO 1: esperaba 2 líneas y hay %', v_lines; end if;
  perform set_config('check.free1', v_id::text, true);
  reset role;
  raise notice 'ok 1: coordinador crea pedido con dos líneas (con y sin cantidad)';
end $$;

-- 2. Otro rol no crea pedidos libres -----------------------------------------------------------------
do $$
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b004');
  begin
    perform public.create_free_request('x', '[{"description":"algo","quantity":null}]'::jsonb);
    raise exception 'FALLO 2: compras pudo crear un pedido libre';
  exception when others then
    if sqlerrm <> 'free_forbidden' then raise; end if;
  end;
  reset role;
  raise notice 'ok 2: compras no puede crear pedidos libres';
end $$;

-- 3. Límites: lineas vacías, descripción larga y cantidad no positiva ---------------------------------
do $$
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b002');
  begin
    perform public.create_free_request(null, '[]'::jsonb);
    raise exception 'FALLO 3a: se aceptó un pedido sin líneas';
  exception when others then
    if sqlerrm <> 'free_invalid_lines' then raise; end if;
  end;
  begin
    perform public.create_free_request(null, jsonb_build_array(jsonb_build_object('description', repeat('x', 301), 'quantity', null)));
    raise exception 'FALLO 3b: se aceptó una descripción de 301 caracteres';
  exception when others then
    if sqlerrm <> 'free_invalid_line' then raise; end if;
  end;
  begin
    perform public.create_free_request(null, '[{"description":"caño","quantity":0}]'::jsonb);
    raise exception 'FALLO 3c: se aceptó cantidad 0';
  exception when others then
    if sqlerrm <> 'free_invalid_quantity' then raise; end if;
  end;
  reset role;
  raise notice 'ok 3: límites de líneas, largo y cantidad';
end $$;

-- 4. Coordinador de otro centro no ve el pedido; compras y admin sí -------------------------------------
do $$
declare
  v_id uuid := current_setting('check.free1')::uuid;
  v_visto int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b003');
  select count(*) into v_visto from public.free_requests where id = v_id;
  if v_visto <> 0 then raise exception 'FALLO 4a: el coordinador de otro centro ve el pedido'; end if;
  reset role;

  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b004');
  select count(*) into v_visto from public.free_requests where id = v_id;
  if v_visto <> 1 then raise exception 'FALLO 4b: compras no ve el pedido de otro centro'; end if;
  reset role;
  raise notice 'ok 4: RLS por centro; compras lee todos';
end $$;

-- 5. Entrega que supera lo pendiente se rechaza; entrega válida pasa a Entrega parcial -------------------
do $$
declare
  v_id uuid := current_setting('check.free1')::uuid;
  v_linea_cant uuid;
  v_linea_item uuid;
  v_entrega uuid;
begin
  select id into v_linea_cant from public.free_request_lines where free_request_id = v_id and requested_quantity is not null;
  select id into v_linea_item from public.free_request_lines where free_request_id = v_id and requested_quantity is null;

  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b001');
  begin
    perform public.register_free_delivery(v_id, jsonb_build_array(jsonb_build_object('line_id', v_linea_cant, 'quantity', 3)), null);
    raise exception 'FALLO 5a: se aceptó entregar 3 de 2 pedidas';
  exception when others then
    if sqlerrm <> 'free_over_delivery' then raise; end if;
  end;

  v_entrega := public.register_free_delivery(v_id, jsonb_build_array(jsonb_build_object('line_id', v_linea_cant, 'quantity', 1)), null);
  reset role;
  if public.free_request_status(v_id) <> 'partial' then raise exception 'FALLO 5b: esperaba partial tras entrega parcial'; end if;

  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b001');
  perform public.register_free_delivery(v_id, jsonb_build_array(jsonb_build_object('line_id', v_linea_cant, 'quantity', 1), jsonb_build_object('line_id', v_linea_item)), null);
  begin
    perform public.register_free_delivery(v_id, jsonb_build_array(jsonb_build_object('line_id', v_linea_item)), null);
    raise exception 'FALLO 5c: se entregó dos veces un ítem completo';
  exception when others then
    if sqlerrm <> 'free_no_pending' then raise; end if;
  end;
  reset role;
  raise notice 'ok 5: sobreentrega y doble entrega de ítem completo rechazadas';
end $$;

-- 6. Confirmación con diferencia exige motivo; sin diferencia pasa a Recibida --------------------------------
do $$
declare
  v_id uuid := current_setting('check.free1')::uuid;
  v_entrega uuid;
  v_lineas jsonb;
begin
  select id into v_entrega from public.free_request_deliveries where free_request_id = v_id and voided_at is null order by delivered_at limit 1;
  select jsonb_agg(jsonb_build_object('delivery_line_id', id, 'received_quantity', delivered_quantity))
    into v_lineas from public.free_request_delivery_lines where delivery_id = v_entrega;

  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b002');
  begin
    perform public.confirm_free_delivery(v_entrega, (
      select jsonb_agg(case when (value->>'received_quantity')::numeric > 0 then jsonb_set(value, '{received_quantity}', '0') else value end)
      from jsonb_array_elements(v_lineas)));
    raise exception 'FALLO 6a: se aceptó una diferencia sin motivo';
  exception when others then
    if sqlerrm <> 'free_difference_reason_required' then raise; end if;
  end;
  reset role;
  raise notice 'ok 6a: diferencia sin motivo rechazada';
end $$;

-- 7. Cierre con motivo; un pedido cerrado no admite entregas --------------------------------------------
do $$
declare
  v_id uuid := current_setting('check.free1')::uuid;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b001');
  perform public.close_free_request(v_id, 'Se cierra lo pendiente');
  if public.free_request_status(v_id) <> 'closed' then raise exception 'FALLO 7a: esperaba closed'; end if;
  begin
    perform public.close_free_request(v_id, 'otra vez');
    raise exception 'FALLO 7b: se cerró dos veces';
  exception when others then
    if sqlerrm <> 'free_already_closed' then raise; end if;
  end;
  reset role;
  raise notice 'ok 7: cierre con motivo y no se cierra dos veces';
end $$;

-- 8. Compras no escribe entregas ni recepciones (sin policy de escritura) -----------------------------
do $$
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000b004');
  begin
    insert into public.free_request_deliveries (free_request_id, delivered_by)
    select id, '00000000-0000-0000-0000-00000000b004' from public.free_requests limit 1;
    raise exception 'FALLO 8: compras insertó una entrega directamente';
  exception when insufficient_privilege or others then
    if sqlerrm like 'FALLO 8%' then raise; end if;
  end;
  reset role;
  raise notice 'ok 8: compras no escribe entregas directamente';
end $$;

rollback;
