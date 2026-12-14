-- =============================================================================
-- 014 • Destinos e formatos de conteúdo cadastrados pela equipe
--  canais_personalizados: destinos novos (id estável "c-…", nome exibido)
--  formatos_personalizados: formatos novos ligados a um destino (padrão ou novo)
--  Leitura: toda a equipe. Cadastro: editor ou administrador. Remoção: administrador.
-- Idempotente.
-- =============================================================================
create table if not exists public.canais_personalizados (
  id          text primary key check (id ~ '^c-[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) between 3 and 40),
  nome        text not null check (char_length(btrim(nome)) between 1 and 40),
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);
create unique index if not exists canais_personalizados_nome_uidx on public.canais_personalizados (lower(btrim(nome)));

create table if not exists public.formatos_personalizados (
  id          uuid primary key default gen_random_uuid(),
  canal       text not null check (char_length(canal) between 1 and 40),
  nome        text not null check (char_length(btrim(nome)) between 1 and 40),
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);
create unique index if not exists formatos_personalizados_uidx on public.formatos_personalizados (canal, lower(btrim(nome)));

alter table public.canais_personalizados  enable row level security;
alter table public.formatos_personalizados enable row level security;
grant select, insert, delete on public.canais_personalizados  to authenticated;
grant select, insert, delete on public.formatos_personalizados to authenticated;

drop policy if exists canais_personalizados_select on public.canais_personalizados;
create policy canais_personalizados_select on public.canais_personalizados for select to authenticated using ((select public.is_member()));
drop policy if exists canais_personalizados_insert on public.canais_personalizados;
create policy canais_personalizados_insert on public.canais_personalizados for insert to authenticated with check ((select public.can_edit()));
drop policy if exists canais_personalizados_delete on public.canais_personalizados;
create policy canais_personalizados_delete on public.canais_personalizados for delete to authenticated using ((select public.is_admin()));

drop policy if exists formatos_personalizados_select on public.formatos_personalizados;
create policy formatos_personalizados_select on public.formatos_personalizados for select to authenticated using ((select public.is_member()));
drop policy if exists formatos_personalizados_insert on public.formatos_personalizados;
create policy formatos_personalizados_insert on public.formatos_personalizados for insert to authenticated with check ((select public.can_edit()));
drop policy if exists formatos_personalizados_delete on public.formatos_personalizados;
create policy formatos_personalizados_delete on public.formatos_personalizados for delete to authenticated using ((select public.is_admin()));

-- Quem cadastrou e quando (o cliente não escolhe), e registro no histórico
create or replace function public.personalizados_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.created_by := auth.uid();
  new.created_at := now();
  new.nome := regexp_replace(btrim(new.nome), '\s+', ' ', 'g');
  if tg_table_name = 'canais_personalizados' then
    perform public.log_event('NOTA', format('Novo destino cadastrado: "%s".', new.nome));
  else
    perform public.log_event('NOTA', format('Novo formato "%s" cadastrado para o destino %s.', new.nome, new.canal));
  end if;
  return new;
end $$;
drop trigger if exists canais_personalizados_stamp on public.canais_personalizados;
create trigger canais_personalizados_stamp before insert on public.canais_personalizados for each row execute function public.personalizados_stamp();
drop trigger if exists formatos_personalizados_stamp on public.formatos_personalizados;
create trigger formatos_personalizados_stamp before insert on public.formatos_personalizados for each row execute function public.personalizados_stamp();
