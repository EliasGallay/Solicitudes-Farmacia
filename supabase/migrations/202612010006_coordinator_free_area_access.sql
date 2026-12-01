-- Pedido único, paso 3: el coordinador tiene acceso al rubro de compras generales (kind 'free') sin que
-- haya que asignárselo en profile_areas. Es el mismo criterio que la política de areas de 202611300008.
-- La RLS de requests sigue exigiendo el centro propio además de has_area, así que el coordinador solo ve
-- los pedidos de su centro.
-- Requiere 202612010005_compras_generales_request_rpc.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.

create or replace function public.has_area(requested_area text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid()
      and p.active = true
      and (
        p.role = 'admin'
        or exists (select 1 from public.profile_areas pa where pa.user_id = p.user_id and pa.area = requested_area)
        or (
          p.role = 'coordinator'
          and exists (select 1 from public.areas a where a.key = requested_area and a.kind = 'free')
        )
      )
  );
$$;

notify pgrst, 'reload schema';
