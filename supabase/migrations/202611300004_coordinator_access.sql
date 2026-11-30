-- Rol "Coordinador de centro" (coordinator), parte 2: perfil, alta de usuarios y pedidos normales.
-- Requiere 202611300001_coordinator_role.sql (aplicada antes, en su propia ejecución) y
-- 202611110002_purchasing_access.sql. Aplicar únicamente en el proyecto remoto de desarrollo revisado.
--
-- El coordinador tiene centro y rubros, como el solicitante: sus pedidos normales (create_request_with_items,
-- que ya usa has_area y su centro) no cambian. Acá solo se le permite insertar ítems y se extiende la alta
-- de usuarios. Las RPC de recepción y gestión de pedidos normales siguen exigiendo 'requester' (ver
-- docs/plans/diseno-pedido-libre-coordinador.md: pendiente decidir si el coordinador también confirma).

-- 1. Perfil ---------------------------------------------------------------------------------------

alter table public.profiles drop constraint requester_center_required;
alter table public.profiles add constraint requester_center_required check (
  (role in ('requester', 'coordinator') and health_center_id is not null)
  or (role in ('admin', 'purchasing') and health_center_id is null)
);

-- 2. Alta de usuarios: igual que 202611110002, con el coordinador como el solicitante (centro y rubros).

create or replace function public.admin_save_user(
  target_user_id uuid,
  new_full_name text,
  new_role public.app_role,
  new_health_center_id uuid,
  new_areas text[]
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_admin();

  if not exists (select 1 from auth.users where id = target_user_id) then
    raise exception 'La cuenta no existe' using errcode = 'P0002';
  end if;

  if target_user_id = auth.uid() and new_role <> 'admin' then
    raise exception 'No podés quitarte el rol de administrador' using errcode = '42501';
  end if;

  if new_role in ('requester', 'coordinator') then
    if new_health_center_id is null or not exists (select 1 from public.health_centers where id = new_health_center_id) then
      raise exception 'Centro de salud requerido' using errcode = '23514';
    end if;
    if coalesce(cardinality(new_areas), 0) = 0 then
      raise exception 'El solicitante necesita al menos un rubro' using errcode = '23514';
    end if;
    if exists (select 1 from unnest(new_areas) a where not exists (select 1 from public.areas where key = a)) then
      raise exception 'Rubro inválido' using errcode = '23503';
    end if;
  end if;

  insert into public.profiles (user_id, full_name, role, health_center_id)
  values (
    target_user_id,
    btrim(new_full_name),
    new_role,
    case when new_role in ('requester', 'coordinator') then new_health_center_id end
  )
  on conflict (user_id) do update
  set full_name = excluded.full_name,
      role = excluded.role,
      health_center_id = excluded.health_center_id;

  delete from public.profile_areas
  where user_id = target_user_id
    and (new_role not in ('requester', 'coordinator') or area <> all(new_areas));

  if new_role in ('requester', 'coordinator') then
    insert into public.profile_areas (user_id, area)
    select distinct target_user_id, a from unnest(new_areas) a
    on conflict do nothing;
  end if;
end;
$$;

-- 3. Pedidos normales: el coordinador también inserta ítems (solo sobre solicitudes que ve). ----------

drop policy if exists request_items_insert_allowed on public.request_items;
create policy request_items_insert_allowed on public.request_items
for insert to authenticated
with check (
  public.current_app_role() in ('admin', 'requester', 'coordinator')
  and exists (
    select 1 from public.requests r
    where r.id = request_items.request_id
  )
);
