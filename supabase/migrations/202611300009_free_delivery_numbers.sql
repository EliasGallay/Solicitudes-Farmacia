-- Entregas de compras generales con número de remito (REM-n) de la misma secuencia que las entregas de
-- catálogo: un número no se repite entre los dos tipos. Requiere 202610020001_request_management.sql
-- (deliveries.delivery_number) y 202611300002_free_requests.sql. Aplicar únicamente en el proyecto remoto de desarrollo revisado.

do $$
declare
  seq text := pg_get_serial_sequence('public.deliveries', 'delivery_number');
begin
  alter table public.free_request_deliveries add column if not exists delivery_number bigint;
  execute format('update public.free_request_deliveries set delivery_number = nextval(%L) where delivery_number is null', seq);
  execute format('alter table public.free_request_deliveries alter column delivery_number set default nextval(%L)', seq);
  alter table public.free_request_deliveries alter column delivery_number set not null;
end $$;

alter table public.free_request_deliveries add constraint free_request_deliveries_delivery_number_key unique (delivery_number);
