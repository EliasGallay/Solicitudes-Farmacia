-- Pedido único, paso 2: el coordinador crea pedidos de compras generales como solicitudes (requests) del
-- rubro compras_generales, con líneas de texto libre (request_items sin producto). Los códigos de error son
-- los mismos que el pedido libre, así la pantalla de creación no cambia.
-- Requiere 202612010004_free_orders_into_requests.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.
--
-- Reglas:
-- - Cantidad entera, positiva. Sin cantidad (ítem completo) se guarda 1: se entrega una vez.
-- - Hasta 50 líneas, descripción de 1 a 300 caracteres.

create or replace function public.create_compras_generales_request(p_comment text, p_lines jsonb)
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
  v_description text;
  v_quantity_json jsonb;
  v_quantity numeric;
begin
  if public.current_app_role() is distinct from 'coordinator' or v_center is null then
    raise exception 'free_forbidden';
  end if;
  if v_comment is not null and length(v_comment) > 500 then
    raise exception 'free_invalid_comment';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 50 then
    raise exception 'free_invalid_lines';
  end if;

  insert into public.requests (health_center_id, created_by, area, observations)
  values (v_center, auth.uid(), 'compras_generales', v_comment)
  returning id into v_id;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_description := nullif(btrim(coalesce(v_line->>'description', '')), '');
    if v_description is null or length(v_description) > 300 then
      raise exception 'free_invalid_line';
    end if;

    v_quantity_json := v_line->'quantity';
    if v_quantity_json is null or jsonb_typeof(v_quantity_json) = 'null' then
      v_quantity := 1;
    elsif jsonb_typeof(v_quantity_json) <> 'number' then
      raise exception 'free_invalid_quantity';
    else
      v_quantity := (v_quantity_json #>> '{}')::numeric;
      if v_quantity <= 0 or v_quantity <> trunc(v_quantity) or v_quantity > 99999999 then
        raise exception 'free_invalid_quantity';
      end if;
    end if;

    insert into public.request_items (request_id, product_id, description, requested_quantity, closed_quantity)
    values (v_id, null, v_description, v_quantity::integer, 0);
  end loop;

  return v_id;
end;
$$;

revoke execute on function public.create_compras_generales_request(text, jsonb) from public, anon;
grant execute on function public.create_compras_generales_request(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
