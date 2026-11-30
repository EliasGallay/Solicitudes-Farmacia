-- "Compras generales" como rubro real (kind 'free'): los pedidos de compra general son solicitudes del rubro
-- compras_generales, igual que las de farmacia o limpieza. El kind lo mantiene fuera del catálogo, de la
-- gestión de rubros y de los selectores de alta (getAreas), como Movilidad.
-- Requiere 202610280001_fleet.sql (columna kind) y 202611300007_solicitudes_unificadas.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.

-- 1. Tipos de rubro: se agrega 'free'.
alter table public.areas drop constraint if exists areas_kind_check;
alter table public.areas add constraint areas_kind_check check (kind in ('supplies', 'fleet', 'free'));

-- 2. El rubro. No tiene productos ni tipos de producto: sus solicitudes son pedidos libres.
insert into public.areas (key, name, kind, active)
values ('compras_generales', 'Compras generales', 'free', true)
on conflict (key) do update set name = excluded.name, kind = 'free', active = true;

-- 3. Visibilidad: el coordinador ve el rubro de compras generales aunque no esté asignado (compras ya ve todos).
drop policy if exists areas_select_allowed on public.areas;
create policy areas_select_allowed on public.areas
for select to authenticated
using (
  public.current_app_role() in ('admin', 'purchasing')
  or public.has_area(key)
  or (kind = 'free' and public.current_app_role() = 'coordinator')
);
