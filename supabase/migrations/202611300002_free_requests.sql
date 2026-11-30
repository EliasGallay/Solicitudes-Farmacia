-- Pedido libre (docs/plans/diseno-pedido-libre-coordinador.md): ítems de texto libre que el coordinador
-- de un centro pide sin normalizar contra el catálogo de farmacia. Tablas propias: no se toca ninguna
-- tabla de pedidos normales. Nada se borra: las anulaciones y cierres van con motivo.
-- Requiere 202611300001_coordinator_role.sql (aplicada antes, en su propia ejecución).
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.

-- 1. Tablas --------------------------------------------------------------------------------------

create table public.free_requests (
  id uuid primary key default gen_random_uuid(),
  health_center_id uuid not null references public.health_centers(id) on delete restrict,
  comment text check (comment is null or (length(comment) between 1 and 500 and comment = btrim(comment))),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(user_id) on delete restrict,
  closed_at timestamptz,
  closed_by uuid references public.profiles(user_id) on delete restrict,
  close_reason text check (close_reason is null or (length(close_reason) between 1 and 500 and close_reason = btrim(close_reason))),
  constraint free_requests_closed_consistent check (
    (closed_at is null and closed_by is null and close_reason is null)
    or (closed_at is not null and closed_by is not null and close_reason is not null)
  )
);

create table public.free_request_lines (
  id uuid primary key default gen_random_uuid(),
  free_request_id uuid not null references public.free_requests(id) on delete restrict,
  position integer not null check (position > 0),
  description text not null check (length(description) between 1 and 300 and description = btrim(description)),
  -- Null: el ítem se entrega completo, una sola vez.
  requested_quantity numeric(10,2) check (requested_quantity is null or requested_quantity > 0),
  unique (free_request_id, position)
);

create table public.free_request_deliveries (
  id uuid primary key default gen_random_uuid(),
  free_request_id uuid not null references public.free_requests(id) on delete restrict,
  delivered_at timestamptz not null default now(),
  delivered_by uuid not null references public.profiles(user_id) on delete restrict,
  comment text check (comment is null or (length(comment) between 1 and 500 and comment = btrim(comment))),
  voided_at timestamptz,
  voided_by uuid references public.profiles(user_id) on delete restrict,
  void_reason text check (void_reason is null or (length(void_reason) between 1 and 500 and void_reason = btrim(void_reason))),
  constraint free_request_deliveries_void_consistent check (
    (voided_at is null and voided_by is null and void_reason is null)
    or (voided_at is not null and voided_by is not null and void_reason is not null)
  )
);

create table public.free_request_delivery_lines (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.free_request_deliveries(id) on delete restrict,
  free_request_line_id uuid not null references public.free_request_lines(id) on delete restrict,
  delivered_quantity numeric(10,2) not null check (delivered_quantity > 0),
  unique (delivery_id, free_request_line_id)
);

-- Confirmación del centro por línea entregada. Sin diferencia, difference_reason es null.
create table public.free_request_line_receipts (
  id uuid primary key default gen_random_uuid(),
  delivery_line_id uuid not null unique references public.free_request_delivery_lines(id) on delete restrict,
  -- Null: ítem sin cantidad, confirmado de forma simple.
  received_quantity numeric(10,2) check (received_quantity is null or received_quantity >= 0),
  difference_reason text check (difference_reason is null or (length(difference_reason) between 1 and 500 and difference_reason = btrim(difference_reason))),
  received_by uuid not null references public.profiles(user_id) on delete restrict,
  received_at timestamptz not null default now()
);

create table public.free_request_observations (
  id uuid primary key default gen_random_uuid(),
  free_request_id uuid not null references public.free_requests(id) on delete restrict,
  body text not null check (length(body) between 1 and 500 and body = btrim(body)),
  author_id uuid not null references public.profiles(user_id) on delete restrict,
  created_at timestamptz not null default now()
);

create index on public.free_requests (health_center_id, created_at desc);
create index on public.free_request_lines (free_request_id);
create index on public.free_request_deliveries (free_request_id);
create index on public.free_request_delivery_lines (delivery_id);
create index on public.free_request_observations (free_request_id, created_at);

-- 2. Estado calculado (no se guarda) -------------------------------------------------------------
-- pending: sin entregas. partial: entregas parciales con pendiente. completed: todo entregado, falta
-- confirmar o hay una diferencia abierta. received: confirmado sin diferencias. closed: cerrada por el admin.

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
    ) then 'pending'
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

-- 3. RLS ----------------------------------------------------------------------------------------
-- Coordinador: su centro. Admin y compras: todos los centros (compras no escribe entregas ni cierra).
-- Las escrituras no tienen policy: solo entran por las RPC security definer de la migración siguiente.

alter table public.free_requests enable row level security;
alter table public.free_request_lines enable row level security;
alter table public.free_request_deliveries enable row level security;
alter table public.free_request_delivery_lines enable row level security;
alter table public.free_request_line_receipts enable row level security;
alter table public.free_request_observations enable row level security;

create policy free_requests_select_allowed on public.free_requests
for select to authenticated
using (
  public.current_app_role() in ('admin', 'purchasing')
  or (public.current_app_role() = 'coordinator' and health_center_id = public.current_health_center_id())
);

create policy free_request_lines_select_allowed on public.free_request_lines
for select to authenticated
using (
  exists (select 1 from public.free_requests r where r.id = free_request_lines.free_request_id)
);

create policy free_request_deliveries_select_allowed on public.free_request_deliveries
for select to authenticated
using (
  exists (select 1 from public.free_requests r where r.id = free_request_deliveries.free_request_id)
);

create policy free_request_delivery_lines_select_allowed on public.free_request_delivery_lines
for select to authenticated
using (
  exists (select 1 from public.free_request_deliveries d where d.id = free_request_delivery_lines.delivery_id)
);

create policy free_request_line_receipts_select_allowed on public.free_request_line_receipts
for select to authenticated
using (
  exists (select 1 from public.free_request_delivery_lines dl where dl.id = free_request_line_receipts.delivery_line_id)
);

create policy free_request_observations_select_allowed on public.free_request_observations
for select to authenticated
using (
  exists (select 1 from public.free_requests r where r.id = free_request_observations.free_request_id)
);

grant select on public.free_requests, public.free_request_lines, public.free_request_deliveries,
  public.free_request_delivery_lines, public.free_request_line_receipts, public.free_request_observations
to authenticated;

revoke execute on function public.free_request_status(uuid) from public, anon;
grant execute on function public.free_request_status(uuid) to authenticated;
