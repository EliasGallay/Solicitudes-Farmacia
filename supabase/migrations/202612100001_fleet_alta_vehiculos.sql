-- Movilidad: el rubro fleet también puede dar de alta vehículos (antes solo el admin).
-- Edición y desactivación siguen siendo solo del admin (vehicles_update_admin no cambia).
-- Requiere 202610280001_fleet.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado, con respaldo previo.

drop policy if exists vehicles_insert_admin on public.vehicles;

create policy vehicles_insert_allowed on public.vehicles
for insert to authenticated
with check (public.current_app_role() = 'admin' or public.has_area('fleet'));
