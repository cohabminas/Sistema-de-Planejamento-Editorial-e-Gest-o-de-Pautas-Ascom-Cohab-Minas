-- =============================================================================
-- Migração 005 — v3.0: Portal público de pautas, disparos programados e caixa
-- de entrada de respostas na aba Sugestões.
--
-- Segurança:
--  * Nada aqui é acessível por "anon". O portal público grava somente pela
--    Edge Function "pautas-publicas" (service_role), que valida tudo.
--  * Contatos, grupos, campanhas e histórico de envios: só administradores
--    (is_admin() já exige 2FA ou dispositivo confiável).
--  * Respostas: administradores veem todas; quem recebeu um encaminhamento vê
--    apenas as que foram encaminhadas a ele. Toda alteração passa por funções
--    (RPC) que verificam o perfil e registram auditoria.
-- Seguro para rodar mais de uma vez.
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

-- 1. Setores (lista oficial usada no formulário) -------------------------------
create table if not exists public.setores (
  id         uuid primary key default gen_random_uuid(),
  nome       text not null unique check (char_length(btrim(nome)) between 2 and 120),
  ativo      boolean not null default true,
  created_at timestamptz not null default now()
);

-- 2. Destinatários e grupos ---------------------------------------------------
create table if not exists public.contatos (
  id         uuid primary key default gen_random_uuid(),
  nome       text not null check (char_length(btrim(nome)) between 1 and 120),
  email      text not null unique
               check (char_length(email) <= 254 and email = lower(btrim(email))
                      and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'),
  setor      text check (setor is null or char_length(setor) <= 120),
  ativo      boolean not null default true,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.contato_grupos (
  id         uuid primary key default gen_random_uuid(),
  nome       text not null unique check (char_length(btrim(nome)) between 1 and 80),
  descricao  text check (descricao is null or char_length(descricao) <= 300),
  created_at timestamptz not null default now()
);

create table if not exists public.contato_grupo_membros (
  grupo_id   uuid not null references public.contato_grupos(id) on delete cascade,
  contato_id uuid not null references public.contatos(id) on delete cascade,
  primary key (grupo_id, contato_id)
);
create index if not exists contato_grupo_membros_contato_idx on public.contato_grupo_membros (contato_id);

-- 3. Campanhas ------------------------------------------------------------------
create table if not exists public.campanhas (
  id              uuid primary key default gen_random_uuid(),
  nome            text not null check (char_length(btrim(nome)) between 1 and 120),
  assunto         text not null check (char_length(btrim(assunto)) between 1 and 200),
  corpo           text not null check (char_length(btrim(corpo)) between 1 and 5000),
  status          text not null default 'rascunho'
                    check (status in ('rascunho', 'ativa', 'pausada', 'concluida', 'cancelada', 'erro')),
  tipo_agenda     text not null default 'agora'
                    check (tipo_agenda in ('agora', 'unica', 'semanal', 'quinzenal', 'mensal')),
  fuso            text not null default 'America/Sao_Paulo' check (char_length(fuso) <= 60),
  hora            time,
  dias_semana     smallint[] not null default '{}' check (dias_semana <@ array[0,1,2,3,4,5,6]::smallint[]),
  data_unica      date,
  dia_mes         smallint check (dia_mes is null or dia_mes between 1 and 31),
  regra_mes_curto text not null default 'ultimo_dia' check (regra_mes_curto in ('ultimo_dia', 'pular')),
  data_inicio     date,
  next_run_at     timestamptz,
  last_run_at     timestamptz,
  aviso           text check (aviso is null or char_length(aviso) <= 500),
  public_token    text not null unique default encode(extensions.gen_random_bytes(12), 'hex'),
  created_by      uuid references auth.users(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists campanhas_due_idx on public.campanhas (next_run_at) where status = 'ativa';

create table if not exists public.campanha_destinatarios (
  id          uuid primary key default gen_random_uuid(),
  campanha_id uuid not null references public.campanhas(id) on delete cascade,
  contato_id  uuid references public.contatos(id) on delete cascade,
  grupo_id    uuid references public.contato_grupos(id) on delete cascade,
  check ((contato_id is null) <> (grupo_id is null))
);
create unique index if not exists campanha_dest_contato_uq on public.campanha_destinatarios (campanha_id, contato_id) where contato_id is not null;
create unique index if not exists campanha_dest_grupo_uq   on public.campanha_destinatarios (campanha_id, grupo_id)   where grupo_id is not null;

-- 4. Execuções e envios (histórico; escrito só pelo servidor) ---------------------
create table if not exists public.campanha_execucoes (
  id            uuid primary key default gen_random_uuid(),
  campanha_id   uuid not null references public.campanhas(id) on delete cascade,
  agendada_para timestamptz not null,
  tipo          text not null default 'agendada' check (tipo in ('agendada', 'manual', 'teste')),
  status        text not null default 'processando'
                  check (status in ('processando', 'concluida', 'parcial', 'erro', 'ignorada')),
  total         integer not null default 0,
  aceitos       integer not null default 0,
  falhas        integer not null default 0,
  erro          text check (erro is null or char_length(erro) <= 500),
  criado_por    uuid references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  concluida_em  timestamptz,
  unique (campanha_id, agendada_para, tipo)
);
create index if not exists campanha_execucoes_campanha_idx on public.campanha_execucoes (campanha_id, created_at desc);

create table if not exists public.envios (
  id                uuid primary key default gen_random_uuid(),
  execucao_id       uuid not null references public.campanha_execucoes(id) on delete cascade,
  contato_id        uuid references public.contatos(id) on delete set null,
  email             text not null check (char_length(email) <= 254),
  nome              text check (nome is null or char_length(nome) <= 120),
  status            text not null default 'pendente'
                      check (status in ('pendente', 'enviando', 'aceito', 'falha', 'falha_definitiva', 'incerto')),
  tentativas        smallint not null default 0,
  proxima_tentativa timestamptz not null default now(),
  provider_id       text check (provider_id is null or char_length(provider_id) <= 200),
  erro              text check (erro is null or char_length(erro) <= 500),
  enviado_em        timestamptz,
  updated_at        timestamptz not null default now(),
  unique (execucao_id, email)
);
create index if not exists envios_fila_idx on public.envios (proxima_tentativa) where status in ('pendente', 'falha');

-- 5. Respostas do portal (caixa de entrada) -------------------------------------
create table if not exists public.pautas_recebidas (
  id             uuid primary key default gen_random_uuid(),
  tipo           text not null check (tipo in ('agenda', 'realizada', 'outra')),
  titulo         text not null check (char_length(btrim(titulo)) between 1 and 200),
  nome           text not null check (char_length(btrim(nome)) between 1 and 120),
  setor          text not null check (char_length(btrim(setor)) between 1 and 120),
  email          text not null check (char_length(email) <= 254),
  data_atividade date,
  hora_atividade time,
  local          text check (local is null or char_length(local) <= 300),
  respostas      jsonb not null default '{}'::jsonb check (pg_column_size(respostas) <= 60000),
  campanha_id    uuid references public.campanhas(id) on delete set null,
  enviado_em     timestamptz not null default now(),
  status         text not null default 'nova'
                   check (status in ('nova', 'em_analise', 'encaminhada', 'convertida', 'arquivada')),
  responsavel_id uuid references public.profiles(id) on delete set null,
  orientacao     text check (orientacao is null or char_length(orientacao) <= 2000),
  pauta_id       uuid unique references public.pautas(id) on delete set null,
  submission_key uuid not null unique,
  visualizada_em timestamptz,
  updated_at     timestamptz not null default now()
);
create index if not exists pautas_recebidas_enviado_idx on public.pautas_recebidas (enviado_em desc);
create index if not exists pautas_recebidas_resp_idx on public.pautas_recebidas (responsavel_id);

create table if not exists public.pauta_recebida_eventos (
  id                uuid primary key default gen_random_uuid(),
  pauta_recebida_id uuid not null references public.pautas_recebidas(id) on delete cascade,
  actor_id          uuid references auth.users(id) on delete set null,
  actor_nome        text,
  acao              text not null check (acao in ('recebida', 'status', 'encaminhada', 'convertida', 'nota', 'complemento_solicitado')),
  detalhe           text check (detalhe is null or char_length(detalhe) <= 2000),
  metadados         jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now()
);
create index if not exists pauta_recebida_eventos_idx on public.pauta_recebida_eventos (pauta_recebida_id, created_at);

-- Limite de envios por origem (só o hash diário do IP; apagado após 1 dia)
create table if not exists public.submissao_limites (
  id         bigint generated always as identity primary key,
  ip_hash    text not null,
  created_at timestamptz not null default now()
);
create index if not exists submissao_limites_idx on public.submissao_limites (ip_hash, created_at);

-- 6. updated_at automático -------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;

do $$ declare t text; begin
  foreach t in array array['contatos', 'campanhas', 'envios', 'pautas_recebidas'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.touch_updated_at()', t || '_touch', t);
  end loop;
end $$;

-- Normaliza e-mail de contatos
create or replace function public.normalize_contato()
returns trigger language plpgsql set search_path = public as $$
begin
  new.email := lower(btrim(new.email));
  new.nome := btrim(new.nome);
  new.setor := nullif(btrim(coalesce(new.setor, '')), '');
  return new;
end $$;
drop trigger if exists contatos_normalize on public.contatos;
create trigger contatos_normalize before insert or update on public.contatos
  for each row execute function public.normalize_contato();

-- 7. Permissões e RLS -------------------------------------------------------------
do $$ declare t text; begin
  foreach t in array array['setores', 'contatos', 'contato_grupos', 'contato_grupo_membros', 'campanhas',
                           'campanha_destinatarios', 'campanha_execucoes', 'envios', 'pautas_recebidas',
                           'pauta_recebida_eventos', 'submissao_limites'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to service_role;

-- Administração (tabelas de cadastro e campanhas): só administradores
grant select, insert, update, delete on public.setores, public.contatos, public.contato_grupos,
  public.contato_grupo_membros, public.campanhas, public.campanha_destinatarios to authenticated;
grant select on public.campanha_execucoes, public.envios, public.pauta_recebida_eventos to authenticated;
grant select on public.pautas_recebidas to authenticated;

do $$ declare t text; begin
  foreach t in array array['setores', 'contatos', 'contato_grupos', 'contato_grupo_membros', 'campanhas', 'campanha_destinatarios'] loop
    execute format('drop policy if exists %I on public.%I', t || '_admin_all', t);
    execute format('create policy %I on public.%I for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()))', t || '_admin_all', t);
  end loop;
  foreach t in array array['campanha_execucoes', 'envios', 'pauta_recebida_eventos'] loop
    execute format('drop policy if exists %I on public.%I', t || '_admin_select', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.is_admin()))', t || '_admin_select', t);
  end loop;
end $$;

drop policy if exists pautas_recebidas_select on public.pautas_recebidas;
create policy pautas_recebidas_select on public.pautas_recebidas for select to authenticated
  using ((select public.is_admin()) or (responsavel_id = (select auth.uid()) and (select public.is_member())));
-- (sem políticas de INSERT/UPDATE/DELETE: alterações só pelas funções abaixo)

-- 8. Funções de tratamento das respostas (RPC) --------------------------------------
create or replace function public._actor_nome()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select nome from public.profiles where id = auth.uid()), 'Sistema')
$$;

create or replace function public.pauta_recebida_status(p_id uuid, p_status text, p_nota text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas;
begin
  if not public.is_admin() then raise exception 'Somente administradores com 2FA podem alterar respostas.' using errcode = '42501'; end if;
  if p_status not in ('nova', 'em_analise', 'arquivada') then raise exception 'Status inválido.' using errcode = '22023'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.status = 'convertida' then raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '22023'; end if;
  update public.pautas_recebidas set status = p_status, visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'status', left(nullif(btrim(coalesce(p_nota, '')), ''), 2000),
          jsonb_build_object('de', r.status, 'para', p_status));
  perform public.log_event('SUGESTÃO', format('Resposta do portal "%s" marcada como %s.', r.titulo,
    case p_status when 'em_analise' then 'em análise' when 'arquivada' then 'arquivada' else 'nova' end));
end $$;

create or replace function public.pauta_recebida_nota(p_id uuid, p_texto text, p_acao text default 'nota')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente administradores com 2FA.' using errcode = '42501'; end if;
  if p_acao not in ('nota', 'complemento_solicitado') then raise exception 'Ação inválida.' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_texto, ''))) = 0 then raise exception 'Escreva a anotação.' using errcode = '22023'; end if;
  if not exists (select 1 from public.pautas_recebidas where id = p_id) then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe)
  values (p_id, auth.uid(), public._actor_nome(), p_acao, left(btrim(p_texto), 2000));
  update public.pautas_recebidas set visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
end $$;

create or replace function public.pauta_recebida_visualizar(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then return; end if;
  update public.pautas_recebidas set visualizada_em = now() where id = p_id and visualizada_em is null;
end $$;

create or replace function public.pauta_recebida_encaminhar(p_id uuid, p_responsavel uuid, p_orientacao text)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas; v_nome text;
begin
  if not public.is_admin() then raise exception 'Somente administradores com 2FA podem encaminhar.' using errcode = '42501'; end if;
  select nome into v_nome from public.profiles where id = p_responsavel and ativo;
  if v_nome is null then raise exception 'Escolha um usuário ativo do sistema.' using errcode = '22023'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.status = 'convertida' then raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '22023'; end if;
  update public.pautas_recebidas
     set status = 'encaminhada', responsavel_id = p_responsavel,
         orientacao = left(nullif(btrim(coalesce(p_orientacao, '')), ''), 2000),
         visualizada_em = coalesce(visualizada_em, now())
   where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'encaminhada', left(nullif(btrim(coalesce(p_orientacao, '')), ''), 2000),
          jsonb_build_object('responsavel_id', p_responsavel, 'responsavel_nome', v_nome));
  perform public.log_event('SUGESTÃO', format('Resposta do portal "%s" encaminhada para %s.', r.titulo, v_nome));
end $$;

-- Conversão atômica: cria a pauta e vincula à resposta (uma única vez)
create or replace function public.pauta_recebida_converter(
  p_id uuid, p_titulo text, p_data date, p_tipo text, p_nivel text, p_status text,
  p_responsaveis text[], p_formato text, p_editoria text, p_descricao text)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas; v_pauta uuid;
begin
  if not public.is_admin() then raise exception 'Somente administradores com 2FA podem converter respostas.' using errcode = '42501'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.pauta_id is not null or r.status = 'convertida' then
    raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '23505';
  end if;
  insert into public.pautas (titulo, data, tipo, nivel, status, responsaveis, formato, editoria, descricao)
  values (btrim(p_titulo), p_data, coalesce(p_tipo, 'FRIA'), coalesce(p_nivel, 'media'), coalesce(p_status, 'A Fazer'),
          coalesce(p_responsaveis, '{}'), nullif(btrim(coalesce(p_formato, '')), ''), coalesce(nullif(btrim(coalesce(p_editoria, '')), ''), 'Serviços'),
          nullif(btrim(coalesce(p_descricao, '')), ''))
  returning id into v_pauta;
  update public.pautas_recebidas set status = 'convertida', pauta_id = v_pauta, visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'convertida', format('Convertida na pauta "%s" (%s).', btrim(p_titulo), to_char(p_data, 'DD/MM/YYYY')),
          jsonb_build_object('pauta_id', v_pauta));
  perform public.log_event('SUGESTÃO', format('Resposta do portal "%s" convertida em pauta.', r.titulo));
  return v_pauta;
end $$;

-- 9. Funções do servidor de disparos (somente service_role) -------------------------
-- Reserva atômica de uma execução: impede envio duplicado mesmo com chamadas simultâneas
create or replace function public.disparos_reservar(
  p_campanha uuid, p_agendada timestamptz, p_proxima timestamptz, p_tipo text default 'agendada', p_criado_por uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.campanhas; v uuid; n int;
begin
  select * into c from public.campanhas where id = p_campanha for update;
  if not found then return null; end if;
  if p_tipo = 'agendada' and (c.status <> 'ativa' or c.next_run_at is distinct from p_agendada) then return null; end if;
  insert into public.campanha_execucoes (campanha_id, agendada_para, tipo, status, criado_por)
  values (p_campanha, p_agendada, p_tipo, 'processando', p_criado_por)
  on conflict (campanha_id, agendada_para, tipo) do nothing
  returning id into v;
  if v is null then return null; end if;

  -- Fotografia dos destinatários no momento do envio (contatos ativos, diretos + grupos)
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
       set last_run_at = now(),
           next_run_at = case when p_tipo = 'agendada' then p_proxima else next_run_at end,
           status = case
             when p_tipo = 'agendada' and p_proxima is null then 'concluida'
             when p_tipo = 'manual' and c.tipo_agenda = 'agora' then 'concluida'
             else status end
     where id = p_campanha;
  end if;
  return v;
end $$;

-- Ocorrência perdida (servidor fora do ar no horário): registra e não dispara atrasado
create or replace function public.disparos_registrar_perdida(p_campanha uuid, p_agendada timestamptz, p_proxima timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.campanhas
     set next_run_at = p_proxima,
         status = case when p_proxima is null then 'concluida' else status end,
         aviso = format('Envio de %s não foi feito no horário (servidor indisponível). Por segurança, não foi disparado atrasado; envie manualmente se ainda fizer sentido.',
                        to_char(p_agendada at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'))
   where id = p_campanha and next_run_at = p_agendada;
  insert into public.campanha_execucoes (campanha_id, agendada_para, tipo, status, erro, concluida_em)
  values (p_campanha, p_agendada, 'agendada', 'ignorada', 'Ocorrência perdida: não enviada automaticamente fora do horário.', now())
  on conflict do nothing;
end $$;

-- Cron: confere o segredo guardado no Vault
create or replace function public.disparos_verificar_cron(p_segredo text)
returns boolean language sql stable security definer set search_path = public, vault as $$
  select coalesce((select decrypted_secret = p_segredo from vault.decrypted_secrets where name = 'disparos_cron_secret' limit 1), false)
$$;

-- 10. Execução das funções --------------------------------------------------------
revoke execute on function public.touch_updated_at(), public.normalize_contato(), public._actor_nome(),
  public.pauta_recebida_status(uuid, text, text), public.pauta_recebida_nota(uuid, text, text),
  public.pauta_recebida_visualizar(uuid), public.pauta_recebida_encaminhar(uuid, uuid, text),
  public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text),
  public.disparos_reservar(uuid, timestamptz, timestamptz, text, uuid),
  public.disparos_registrar_perdida(uuid, timestamptz, timestamptz),
  public.disparos_verificar_cron(text)
  from public, anon, authenticated;

grant execute on function public.pauta_recebida_status(uuid, text, text), public.pauta_recebida_nota(uuid, text, text),
  public.pauta_recebida_visualizar(uuid), public.pauta_recebida_encaminhar(uuid, uuid, text),
  public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text)
  to authenticated;

grant execute on function public.disparos_reservar(uuid, timestamptz, timestamptz, text, uuid),
  public.disparos_registrar_perdida(uuid, timestamptz, timestamptz),
  public.disparos_verificar_cron(text), public._actor_nome()
  to service_role;

-- 11. Atualização automática do painel (sem indicador "ao vivo") -------------------
do $$ declare t text; begin
  foreach t in array array['pautas_recebidas', 'campanhas', 'campanha_execucoes'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
exception when undefined_object then null;
end $$;
