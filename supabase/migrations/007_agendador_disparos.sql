-- =============================================================================
-- 007 — Agendador real (pg_cron + pg_net) da Edge Function "disparos"
-- O segredo é gerado DENTRO do banco e guardado no Vault (nunca sai do servidor).
-- Rollback: select cron.unschedule('disparos-tick');
-- =============================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'disparos_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'disparos_cron_secret', 'Segredo do agendador de disparos (pg_cron -> Edge Function disparos)');
  end if;
end $$;

-- Ajuste a URL se o projeto Supabase mudar.
create or replace function public.disparos_cron_tick()
returns bigint language plpgsql security definer set search_path = public, vault, net as $$
declare s text; rid bigint;
begin
  select decrypted_secret into s from vault.decrypted_secrets where name = 'disparos_cron_secret' limit 1;
  if s is null then raise exception 'Segredo do agendador ausente.'; end if;
  select net.http_post(
    url := 'https://vavexyomolwoljlsobeb.supabase.co/functions/v1/disparos',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', s),
    body := jsonb_build_object('action', 'tick'),
    timeout_milliseconds := 55000
  ) into rid;
  return rid;
end $$;
revoke execute on function public.disparos_cron_tick() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'disparos-tick';
select cron.schedule('disparos-tick', '*/5 * * * *', $$select public.disparos_cron_tick()$$);
