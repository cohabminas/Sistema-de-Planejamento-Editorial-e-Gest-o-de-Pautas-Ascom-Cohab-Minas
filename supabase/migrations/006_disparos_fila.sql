-- =============================================================================
-- 006 — Fila de envios: snapshot do conteúdo, reserva concorrente segura,
--        recuperação de envios interrompidos e fechamento das execuções.
-- Aditiva: não apaga dados. Rollback: drop das funções e colunas abaixo.
-- =============================================================================

-- O histórico guarda o assunto/corpo exatamente como foram enviados
-- (editar a campanha afeta só as próximas ocorrências).
alter table public.campanha_execucoes add column if not exists assunto text;
alter table public.campanha_execucoes add column if not exists corpo text;
alter table public.campanha_execucoes add column if not exists public_token text;

create or replace function public.disparos_reservar(
  p_campanha uuid, p_agendada timestamptz, p_proxima timestamptz, p_tipo text default 'agendada', p_criado_por uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.campanhas; v uuid; n int;
begin
  select * into c from public.campanhas where id = p_campanha for update;
  if not found then return null; end if;
  if c.status = 'cancelada' then return null; end if;
  if p_tipo = 'agendada' and (c.status <> 'ativa' or c.next_run_at is distinct from p_agendada) then return null; end if;
  insert into public.campanha_execucoes (campanha_id, agendada_para, tipo, status, criado_por, assunto, corpo, public_token)
  values (p_campanha, p_agendada, p_tipo, 'processando', p_criado_por, c.assunto, c.corpo, c.public_token)
  on conflict (campanha_id, agendada_para, tipo) do nothing
  returning id into v;
  if v is null then return null; end if;

  -- snapshot dos destinatários ATIVOS no momento da execução (contatos + grupos, sem duplicatas)
  insert into public.envios (execucao_id, contato_id, email, nome)
  select v, ct.id, ct.email, ct.nome
    from public.contatos ct
   where ct.ativo
     and (ct.id in (select d.contato_id from public.campanha_destinatarios d where d.campanha_id = p_campanha and d.contato_id is not null)
          or ct.id in (select m.contato_id from public.contato_grupo_membros m
                         join public.campanha_destinatarios d on d.grupo_id = m.grupo_id
                        where d.campanha_id = p_campanha))
  on conflict (execucao_id, email) do nothing;
  get diagnostics n = row_count;
  update public.campanha_execucoes set total = n,
         status = case when n = 0 then 'erro' else 'processando' end,
         erro = case when n = 0 then 'Nenhum destinatário ativo nesta campanha.' else null end,
         concluida_em = case when n = 0 then now() else null end
   where id = v;

  if p_tipo in ('agendada', 'manual') then
    update public.campanhas
       set last_run_at = now(), aviso = null,
           next_run_at = case when p_tipo = 'agendada' then p_proxima else next_run_at end,
           status = case
             when p_tipo = 'agendada' and p_proxima is null then 'concluida'
             when p_tipo = 'manual' and c.tipo_agenda = 'agora' then 'concluida'
             else status end
     where id = p_campanha;
  end if;
  return v;
end $$;

-- Reivindica um lote de envios (pendentes ou com falha temporária vencida).
-- FOR UPDATE SKIP LOCKED: duas execuções simultâneas do agendador nunca pegam o mesmo envio.
create or replace function public.disparos_reivindicar(p_limite int default 40, p_execucao uuid default null)
returns table (id uuid, execucao_id uuid, email text, nome text, tentativas smallint,
               assunto text, corpo text, public_token text, tipo text)
language plpgsql security definer set search_path = public as $$
begin
  return query
  with alvo as (
    select e.id from public.envios e
     where e.status in ('pendente', 'falha') and e.proxima_tentativa <= now() and e.tentativas < 3
       and (p_execucao is null or e.execucao_id = p_execucao)
     order by e.proxima_tentativa
     limit greatest(1, least(p_limite, 100))
     for update skip locked
  ), upd as (
    update public.envios e set status = 'enviando', tentativas = e.tentativas + 1
      from alvo where e.id = alvo.id
    returning e.id, e.execucao_id, e.email, e.nome, e.tentativas
  )
  select upd.id, upd.execucao_id, upd.email, upd.nome, upd.tentativas,
         x.assunto, x.corpo, x.public_token, x.tipo
    from upd join public.campanha_execucoes x on x.id = upd.execucao_id;
end $$;

-- Envio que ficou "enviando" (função interrompida no meio) vira "incerto":
-- não é reenviado às cegas; o administrador decide no histórico.
create or replace function public.disparos_marcar_incertos()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.envios set status = 'incerto',
         erro = 'Envio interrompido: não foi possível confirmar se o provedor recebeu. Verifique antes de reenviar.'
   where status = 'enviando' and updated_at < now() - interval '15 minutes';
  get diagnostics n = row_count;
  return n;
end $$;

-- Recalcula contadores e fecha a execução quando não há mais nada a tentar.
create or replace function public.disparos_finalizar(p_execucao uuid)
returns text language plpgsql security definer set search_path = public as $$
declare a int; f int; i int; abertos int; st text;
begin
  select count(*) filter (where status = 'aceito'),
         count(*) filter (where status = 'falha_definitiva' or (status = 'falha' and tentativas >= 3)),
         count(*) filter (where status = 'incerto'),
         count(*) filter (where status in ('pendente', 'enviando') or (status = 'falha' and tentativas < 3))
    into a, f, i, abertos
    from public.envios where execucao_id = p_execucao;
  if abertos > 0 then
    update public.campanha_execucoes set aceitos = a, falhas = f + i where id = p_execucao;
    return 'processando';
  end if;
  st := case when f + i = 0 then 'concluida' when a > 0 then 'parcial' else 'erro' end;
  update public.campanha_execucoes
     set aceitos = a, falhas = f + i, status = st, concluida_em = coalesce(concluida_em, now()),
         erro = case when st = 'concluida' then null
                     else format('%s envio(s) com falha%s.', f + i, case when i > 0 then format(' (%s com status incerto)', i) else '' end) end
   where id = p_execucao and status <> 'ignorada';
  return st;
end $$;

-- Reabre apenas os envios com falha de uma execução (reenvio confirmado pelo admin).
create or replace function public.disparos_reabrir_falhas(p_execucao uuid, p_incluir_incertos boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.envios set status = 'pendente', tentativas = 0, proxima_tentativa = now(), erro = null
   where execucao_id = p_execucao
     and (status in ('falha', 'falha_definitiva') or (p_incluir_incertos and status = 'incerto'));
  get diagnostics n = row_count;
  if n > 0 then
    update public.campanha_execucoes set status = 'processando', concluida_em = null where id = p_execucao;
  end if;
  return n;
end $$;

revoke execute on function public.disparos_reivindicar(int, uuid), public.disparos_marcar_incertos(),
  public.disparos_finalizar(uuid), public.disparos_reabrir_falhas(uuid, boolean),
  public.disparos_reservar(uuid, timestamptz, timestamptz, text, uuid)
  from public, anon, authenticated;
grant execute on function public.disparos_reivindicar(int, uuid), public.disparos_marcar_incertos(),
  public.disparos_finalizar(uuid), public.disparos_reabrir_falhas(uuid, boolean),
  public.disparos_reservar(uuid, timestamptz, timestamptz, text, uuid)
  to service_role;

-- Checagem de papel para a Edge Function "disparos" (usa o JWT de quem chama)
grant execute on function public.is_admin() to authenticated;
