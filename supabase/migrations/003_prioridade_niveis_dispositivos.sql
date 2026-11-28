-- =============================================================================
-- Migração 003 — v2.2
--  1. Prioridade por nível (baixa, média, alta, urgente) em vez de #1, #2, #3
--  2. Dispositivos confiáveis: só revoga quando um fator 2FA VERIFICADO é removido
-- Seguro para rodar mais de uma vez.
-- =============================================================================

-- 1. Nível de prioridade --------------------------------------------------------
alter table public.pautas
  add column if not exists nivel text not null default 'media';

do $$ begin
  alter table public.pautas
    add constraint pautas_nivel_check check (nivel in ('baixa', 'media', 'alta', 'urgente'));
exception when duplicate_object then null;
end $$;

create index if not exists pautas_nivel_idx on public.pautas (nivel);

-- Preserva a ordem antiga: as 3 primeiras demandas ativas viram "alta";
-- as demais ficam "média". A coluna numérica "prioridade" é mantida intacta.
do $$ begin
  if not exists (select 1 from public.pautas where nivel <> 'media') then
    update public.pautas
       set nivel = 'alta'
     where status <> 'Publicado' and prioridade between 1 and 3;
  end if;
end $$;

-- Auditoria passa a registrar mudança de prioridade
create or replace function public.audit_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rotulo constant jsonb := '{"baixa":"Baixa","media":"Média","alta":"Alta","urgente":"Urgente"}';
begin
  if tg_op = 'INSERT' then
    perform public.log_event('CRIAÇÃO', format('Nova pauta criada: "%s" (%s), prioridade %s.',
      new.titulo, to_char(new.data, 'DD/MM/YYYY'), rotulo ->> new.nivel));
  elsif tg_op = 'UPDATE' then
    if new.status is distinct from old.status then
      perform public.log_event('STATUS', format('Status de "%s" alterado de "%s" para "%s".', new.titulo, old.status, new.status));
    end if;
    if new.nivel is distinct from old.nivel then
      perform public.log_event('HIERARQUIA', format('Prioridade de "%s" alterada de %s para %s.',
        new.titulo, rotulo ->> old.nivel, rotulo ->> new.nivel));
    end if;
    if (new.titulo, new.data, new.tipo, new.responsaveis, new.formato, new.editoria, new.descricao)
       is distinct from
       (old.titulo, old.data, old.tipo, old.responsaveis, old.formato, old.editoria, old.descricao) then
      perform public.log_event('EDIÇÃO', format('Pauta "%s" atualizada.', new.titulo));
    end if;
  elsif tg_op = 'DELETE' then
    perform public.log_event('EXCLUSÃO', format('Pauta excluída: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

-- 2. Dispositivos confiáveis ----------------------------------------------------
-- Antes: QUALQUER fator removido (inclusive cadastros de 2FA não concluídos,
-- que o próprio app e o Supabase limpam) apagava todos os dispositivos.
create or replace function public.on_mfa_factor_removed()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status::text = 'verified' then
    perform public.revoke_trusted_devices(old.user_id);
  end if;
  return old;
end $$;
