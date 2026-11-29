-- =============================================================================
-- 010 • pg_net registrada no schema "extensions" (recomendação do Supabase)
-- pg_net não aceita "alter extension ... set schema": recria a extensão.
-- As funções continuam em net.* (net.http_post), então o agendador não muda.
-- =============================================================================
drop extension if exists pg_net;
create extension if not exists pg_net with schema extensions;
