-- Rol "Coordinador de centro" (coordinator): hace pedidos normales y pedidos libres de su centro.
-- Va sola porque Postgres no permite usar un valor nuevo de enum en la misma transacción que lo agrega:
-- aplicar esta y después 202611300002_free_requests.sql.
-- Aplicar únicamente en el proyecto remoto de desarrollo revisado.

alter type public.app_role add value if not exists 'coordinator';
