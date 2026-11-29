-- =============================================================================
-- 009 • Envio coletivo, cópia (CC) e "Responder para" (Reply-To)
-- - config_envio: uma linha só, editada pelos administradores no painel
--   (Envios › Configurações). Padrão: CC e Reply-To = acs@cohab.mg.gov.br,
--   envio coletivo ligado (um único e-mail com todos os destinatários).
-- - campanha_execucoes guarda como cada disparo saiu (modo, CC, Reply-To),
--   para o histórico mostrar exatamente o que foi usado.
-- =============================================================================

create table if not exists public.config_envio (
  id          smallint primary key default 1 check (id = 1),
  cc          text[]   not null default array['acs@cohab.mg.gov.br']::text[]
                check (cardinality(cc) <= 10),
  reply_to    text     default 'acs@cohab.mg.gov.br'
                check (reply_to is null or (char_length(reply_to) <= 254 and reply_to ~ '^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$')),
  coletivo    boolean  not null default true,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references auth.users(id) on delete set null default auth.uid()
);
insert into public.config_envio (id) values (1) on conflict (id) do nothing;

alter table public.config_envio enable row level security;
grant select, update on public.config_envio to authenticated;
drop policy if exists config_envio_admin_select on public.config_envio;
create policy config_envio_admin_select on public.config_envio for select to authenticated
  using ((select public.is_admin()));
drop policy if exists config_envio_admin_update on public.config_envio;
create policy config_envio_admin_update on public.config_envio for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

create or replace function public.config_envio_touch()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  -- normaliza a lista de cópia: minúsculas, sem espaços, sem repetidos, só endereços válidos
  new.cc := coalesce((select array_agg(distinct e order by e) from (
              select lower(btrim(x)) e from unnest(new.cc) x) s
            where e ~ '^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$'), array[]::text[]);
  new.reply_to := nullif(lower(btrim(coalesce(new.reply_to, ''))), '');
  return new;
end $$;
drop trigger if exists config_envio_touch on public.config_envio;
create trigger config_envio_touch before update on public.config_envio
  for each row execute function public.config_envio_touch();

alter table public.campanha_execucoes
  add column if not exists modo     text check (modo is null or modo in ('coletivo', 'individual')),
  add column if not exists cc       text[],
  add column if not exists reply_to text check (reply_to is null or char_length(reply_to) <= 254);
