-- Pedido libre, parte 3: remitos firmados de una entrega y nombres para la trazabilidad.
-- Requiere 202611300002_free_requests.sql, 202611300003_free_request_rpcs.sql y el bucket
-- `remitos-firmados` de 202610230002_signed_delivery_notes.sql. Aplicar únicamente en el proyecto remoto de desarrollo revisado.
--
-- Reglas (mismas que los remitos de pedidos normales, con su propia tabla):
-- - El admin sube el archivo al bucket privado `remitos-firmados` en `<delivery_id>/<nombre>` y lo registra con
--   register_free_signed_note. Nada se borra.
-- - Ven el remito el admin, compras y el coordinador del centro del pedido.
-- - La política de borrado de archivos no registrados ahora mira las dos tablas: un archivo de pedido libre
--   registrado no se puede borrar desde storage.

-- 1. Tabla ----------------------------------------------------------------------------------------

create table public.free_request_signed_notes (
  id uuid primary key default gen_random_uuid(),
  free_request_id uuid not null references public.free_requests(id) on delete restrict,
  delivery_id uuid not null references public.free_request_deliveries(id) on delete restrict,
  storage_path text not null unique check (length(storage_path) <= 200),
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 5242880),
  created_by uuid not null references public.profiles(user_id) on delete restrict,
  created_at timestamptz not null default now()
);
create index on public.free_request_signed_notes (free_request_id, created_at);
create index on public.free_request_signed_notes (delivery_id);

alter table public.free_request_signed_notes enable row level security;
grant select on public.free_request_signed_notes to authenticated;

create policy free_request_signed_notes_select_allowed on public.free_request_signed_notes
for select to authenticated
using (
  exists (select 1 from public.free_requests r where r.id = free_request_signed_notes.free_request_id)
);

-- 2. Storage -------------------------------------------------------------------------------------

create policy remitos_firmados_select_free on storage.objects
for select to authenticated
using (
  bucket_id = 'remitos-firmados'
  and exists (
    select 1
    from public.free_request_signed_notes n
    join public.free_requests r on r.id = n.free_request_id
    where n.storage_path = storage.objects.name
      and (
        public.current_app_role() in ('admin', 'purchasing')
        or (public.current_app_role() = 'coordinator' and r.health_center_id = public.current_health_center_id())
      )
  )
);

-- Reemplaza la política de 202610230002: ahora tampoco se borran archivos registrados por pedidos libres.
drop policy if exists remitos_firmados_delete_unregistered on storage.objects;
create policy remitos_firmados_delete_unregistered on storage.objects
for delete to authenticated
using (
  bucket_id = 'remitos-firmados'
  and public.current_app_role() = 'admin'
  and not exists (select 1 from public.delivery_signed_notes n where n.storage_path = storage.objects.name)
  and not exists (select 1 from public.free_request_signed_notes n where n.storage_path = storage.objects.name)
);

-- 3. RPC: registrar el remito (admin) -----------------------------------------------------------
-- El archivo ya subido al bucket (en la carpeta de la entrega) se registra una sola vez.

create or replace function public.register_free_signed_note(p_delivery_id uuid, p_path text, p_content_type text, p_size_bytes integer)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_delivery public.free_request_deliveries;
  v_id uuid;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'free_forbidden';
  end if;

  select * into v_delivery from public.free_request_deliveries where id = p_delivery_id for update;
  if not found then
    raise exception 'free_not_found';
  end if;
  if v_delivery.voided_at is not null then
    raise exception 'free_delivery_voided';
  end if;

  if p_content_type not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then
    raise exception 'remito-tipo-invalido';
  end if;
  if p_size_bytes is null or p_size_bytes > 5242880 then
    raise exception 'remito-muy-grande';
  end if;
  if p_size_bytes <= 0 or p_path is null or split_part(p_path, '/', 1) <> v_delivery.id::text then
    raise exception 'remito-invalido';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'remitos-firmados' and name = p_path) then
    raise exception 'remito-invalido';
  end if;
  if exists (select 1 from public.free_request_signed_notes where storage_path = p_path)
    or exists (select 1 from public.delivery_signed_notes where storage_path = p_path) then
    raise exception 'remito-invalido';
  end if;

  insert into public.free_request_signed_notes (free_request_id, delivery_id, storage_path, content_type, size_bytes, created_by)
  values (v_delivery.free_request_id, v_delivery.id, p_path, p_content_type, p_size_bytes, auth.uid())
  returning id into v_id;

  perform public.write_audit('free_signed_note_added', 'free_request_delivery', v_delivery.id, null,
    jsonb_build_object('free_request_id', v_delivery.free_request_id, 'signed_note_id', v_id), 'Remito firmado adjuntado a pedido libre');

  return v_id;
end;
$$;

revoke execute on function public.register_free_signed_note(uuid, text, text, integer) from public, anon;
grant execute on function public.register_free_signed_note(uuid, text, text, integer) to authenticated;

-- 4. Nombres para la trazabilidad -----------------------------------------------------------------
-- profiles solo deja leer el propio perfil y, al admin, todos. Esta función devuelve los nombres de quienes
-- actuaron sobre un pedido libre visible para quien consulta (mismo criterio que la RLS de free_requests).

create or replace function public.free_request_actor_names(target_free_request_id uuid)
returns table (user_id uuid, full_name text)
language sql
stable
security definer
set search_path = public
as $$
  with visible as (
    select r.id, r.created_by, r.closed_by
    from public.free_requests r
    where r.id = target_free_request_id
      and (
        public.current_app_role() in ('admin', 'purchasing')
        or (public.current_app_role() = 'coordinator' and r.health_center_id = public.current_health_center_id())
      )
  ),
  actors as (
    select created_by as uid from visible
    union select closed_by from visible where closed_by is not null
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

revoke execute on function public.free_request_actor_names(uuid) from public, anon;
grant execute on function public.free_request_actor_names(uuid) to authenticated;
