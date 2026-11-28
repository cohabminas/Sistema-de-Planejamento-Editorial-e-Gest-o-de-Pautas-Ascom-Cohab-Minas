-- =============================================================================
-- Migração 004 — v2.3
-- Remove o IP dos dispositivos confiáveis. O IP é dado pessoal (LGPD) e não é
-- usado na verificação de segurança (que usa o hash do código e do navegador).
-- Aplicar DEPOIS de publicar a Edge Function admin-users v4.
-- =============================================================================
alter table public.trusted_devices drop column if exists last_ip;
