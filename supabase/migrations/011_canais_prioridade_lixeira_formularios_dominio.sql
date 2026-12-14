-- =============================================================================
-- 011 • Canal de destino, prioridade automática, lixeira, formulários e domínio
--  01  pautas.canais / sugestoes.canais (catálogo de canais fica no front)
--  03  prioridade calculada pelos dias restantes (config_prioridade, editável)
--  07  exclusão lógica (deleted_*), lixeira e restauração pelo dono (RPC)
--  08  respostas do formulário visíveis à equipe; "Tornar sugestão";
--      mover pauta do calendário para Sugestões sem duplicar
--  10  e-mail restrito ao domínio exato @cohab.mg.gov.br (auth + RLS)
-- Idempotente: pode ser executada de novo sem efeito colateral.
-- =============================================================================

-- ---------------------------------------------------------------- 01 canais
alter table public.pautas    add column if not exists canais text[] not null default '{}';
alter table public.sugestoes add column if not exists canais text[] not null default '{}';
do $$ begin
  alter table public.pautas add constraint pautas_canais_check
    check (cardinality(canais) <= 12 and array_position(canais, null) is null);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.sugestoes add constraint sugestoes_canais_check
    check (cardinality(canais) <= 12 and array_position(canais, null) is null);
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- 03 prioridade automática
create table if not exists public.config_prioridade (
  id          smallint primary key default 1 check (id = 1),
  urgente_ate integer not null default 1 check (urgente_ate between 0 and 60),
  alta_ate    integer not null default 3 check (alta_ate between 1 and 90),
  media_ate   integer not null default 7 check (media_ate between 2 and 180),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references auth.users(id) on delete set null,
  check (urgente_ate < alta_ate and alta_ate < media_ate)
);
insert into public.config_prioridade (id) values (1) on conflict (id) do nothing;
alter table public.config_prioridade enable row level security;
grant select, update on public.config_prioridade to authenticated;
drop policy if exists config_prioridade_select on public.config_prioridade;
create policy config_prioridade_select on public.config_prioridade for select to authenticated
  using ((select public.is_member()));
drop policy if exists config_prioridade_update on public.config_prioridade;
create policy config_prioridade_update on public.config_prioridade for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

create or replace function public.config_prioridade_touch()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
drop trigger if exists config_prioridade_touch on public.config_prioridade;
create trigger config_prioridade_touch before update on public.config_prioridade
  for each row execute function public.config_prioridade_touch();

-- Dias restantes contados no fuso de Brasília (atrasada = negativo → urgente)
create or replace function public.prioridade_por_data(p_data date)
returns text language sql stable security definer set search_path = public as $$
  select case
    when p_data is null then 'media'
    when p_data - (now() at time zone 'America/Sao_Paulo')::date <= c.urgente_ate then 'urgente'
    when p_data - (now() at time zone 'America/Sao_Paulo')::date <= c.alta_ate then 'alta'
    when p_data - (now() at time zone 'America/Sao_Paulo')::date <= c.media_ate then 'media'
    else 'baixa' end
  from (select coalesce((select urgente_ate from public.config_prioridade where id = 1), 1) urgente_ate,
               coalesce((select alta_ate from public.config_prioridade where id = 1), 3) alta_ate,
               coalesce((select media_ate from public.config_prioridade where id = 1), 7) media_ate) c
$$;

-- ---------------------------------------------------------------- 07 exclusão lógica
alter table public.pautas
  add column if not exists deleted_at      timestamptz,
  add column if not exists deleted_by      uuid references auth.users(id) on delete set null,
  add column if not exists deleted_by_nome text,
  add column if not exists delete_motivo   text check (delete_motivo is null or char_length(delete_motivo) <= 300),
  add column if not exists criado_por_nome text;
create index if not exists pautas_deleted_idx on public.pautas (deleted_at) where deleted_at is not null;

-- Dono original preservado mesmo se o usuário for removido depois
update public.pautas p set criado_por_nome = pr.nome
  from public.profiles pr where pr.id = p.created_by and p.criado_por_nome is null;

create or replace function public.stamp_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.titulo := btrim(new.titulo);
  new.canais := coalesce((select array_agg(distinct c order by c) from unnest(coalesce(new.canais, '{}')) c
                           where c is not null and char_length(btrim(c)) between 1 and 40), '{}');
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    new.criado_por_nome := (select nome from public.profiles where id = auth.uid());
    new.deleted_at := null; new.deleted_by := null; new.deleted_by_nome := null; new.delete_motivo := null;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.criado_por_nome := coalesce(old.criado_por_nome, new.criado_por_nome);
    -- exclusão/restauração (feitas só pelas funções) não contam como edição
    if new.deleted_at is distinct from old.deleted_at then
      new.updated_by := old.updated_by;
      new.updated_at := old.updated_at;
      new.nivel := public.prioridade_por_data(new.data);
      return new;
    end if;
  end if;
  new.nivel := public.prioridade_por_data(new.data);
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;

create or replace function public.audit_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.log_event('CRIAÇÃO', format('Nova pauta criada: "%s" (%s).', new.titulo, to_char(new.data, 'DD/MM/YYYY')));
  elsif tg_op = 'UPDATE' then
    if new.deleted_at is distinct from old.deleted_at then
      return new; -- registrado pelas funções de exclusão/restauração
    end if;
    if new.status is distinct from old.status then
      perform public.log_event('STATUS', format('Status de "%s" alterado de "%s" para "%s".', new.titulo, old.status, new.status));
    end if;
    if (new.titulo, new.data, new.tipo, new.responsaveis, new.formato, new.editoria, new.descricao, new.canais)
       is distinct from
       (old.titulo, old.data, old.tipo, old.responsaveis, old.formato, old.editoria, old.descricao, old.canais) then
      perform public.log_event('EDIÇÃO', format('Pauta "%s" atualizada.', new.titulo));
    end if;
  elsif tg_op = 'DELETE' then
    perform public.log_event('EXCLUSÃO', format('Pauta apagada definitivamente: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

-- Ações novas no histórico
do $$ declare c text; begin
  select conname into c from pg_constraint where conrelid = 'public.logs'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%acao%';
  if c is not null then execute format('alter table public.logs drop constraint %I', c); end if;
  alter table public.logs add constraint logs_acao_check check (acao in
    ('CRIAÇÃO','EDIÇÃO','EXCLUSÃO','RESTAURAÇÃO','STATUS','HIERARQUIA','SUGESTÃO','NOTA','USUÁRIO','ACESSO'));
end $$;

-- Leitura: só pautas ativas; edição: só pautas ativas; sem exclusão física pelo app
drop policy if exists pautas_select on public.pautas;
create policy pautas_select on public.pautas for select to authenticated
  using ((select public.is_member()) and deleted_at is null);
drop policy if exists pautas_update on public.pautas;
create policy pautas_update on public.pautas for update to authenticated
  using ((select public.can_edit()) and deleted_at is null)
  with check ((select public.can_edit()) and deleted_at is null);
drop policy if exists pautas_delete on public.pautas;

-- Mover para a lixeira: qualquer pessoa da equipe com permissão de edição, inclusive pautas de colegas
create or replace function public.pauta_excluir(p_id uuid, p_motivo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare p public.pautas; v_nome text := public._actor_nome();
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite excluir pautas.' using errcode = '42501'; end if;
  select * into p from public.pautas where id = p_id for update;
  if not found then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  if p.deleted_at is not null then return; end if; -- já está na lixeira: nada a fazer
  update public.pautas set deleted_at = now(), deleted_by = auth.uid(), deleted_by_nome = v_nome,
         delete_motivo = left(nullif(btrim(coalesce(p_motivo, '')), ''), 300)
   where id = p_id;
  perform public.log_event('EXCLUSÃO', format('Pauta "%s" (%s) movida para a lixeira por %s. Dona/dono: %s.%s',
    p.titulo, to_char(p.data, 'DD/MM/YYYY'), v_nome, coalesce(p.criado_por_nome, 'não identificado'),
    case when nullif(btrim(coalesce(p_motivo, '')), '') is not null then ' Motivo: ' || left(btrim(p_motivo), 200) else '' end));
end $$;

-- Restaurar: só quem criou a pauta (ou administrador com 2FA). Mesma linha → sem duplicar.
create or replace function public.pauta_restaurar(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare p public.pautas; v_sug int;
begin
  if not public.is_member() then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  select * into p from public.pautas where id = p_id for update;
  if not found then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  if p.deleted_at is null then raise exception 'Esta pauta já foi restaurada.' using errcode = '23505'; end if;
  if not (p.created_by = auth.uid() or public.is_admin()) then
    raise exception 'Só quem criou a pauta pode restaurá-la.' using errcode = '42501';
  end if;
  -- se tinha ido para Sugestões, a sugestão gerada sai (a pauta volta ao calendário uma vez só)
  delete from public.sugestoes where origem_pauta_id = p_id;
  get diagnostics v_sug = row_count;
  update public.pautas set deleted_at = null, deleted_by = null, deleted_by_nome = null, delete_motivo = null where id = p_id;
  perform public.log_event('RESTAURAÇÃO', format('Pauta "%s" (%s) restaurada da lixeira por %s.%s',
    p.titulo, to_char(p.data, 'DD/MM/YYYY'), public._actor_nome(),
    case when v_sug > 0 then ' A sugestão criada a partir dela foi retirada.' else '' end));
end $$;

-- Lixeira (aparece no Histórico)
create or replace function public.pautas_lixeira()
returns table (id uuid, titulo text, data date, status text, editoria text, criado_por_nome text,
               deleted_at timestamptz, deleted_by_nome text, delete_motivo text, pode_restaurar boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.titulo, p.data, p.status, p.editoria, coalesce(p.criado_por_nome, pr.nome, 'Não identificado'),
         p.deleted_at, p.deleted_by_nome, p.delete_motivo,
         (p.created_by = auth.uid() or public.is_admin())
    from public.pautas p left join public.profiles pr on pr.id = p.created_by
   where p.deleted_at is not null and public.is_member()
   order by p.deleted_at desc
   limit 300
$$;

-- ---------------------------------------------------------------- 08 sugestões a partir de pauta/resposta
alter table public.sugestoes
  add column if not exists origem_pauta_id    uuid unique references public.pautas(id) on delete set null,
  add column if not exists origem_resposta_id uuid unique references public.pautas_recebidas(id) on delete set null;

create or replace function public.pauta_para_sugestao(p_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare p public.pautas; v uuid;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite mover pautas.' using errcode = '42501'; end if;
  select * into p from public.pautas where id = p_id for update;
  if not found or p.deleted_at is not null then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  insert into public.sugestoes (titulo, tipo, formato, editoria, descricao, canais, origem_pauta_id)
  values (p.titulo, p.tipo, p.formato, p.editoria, p.descricao, p.canais, p.id)
  on conflict (origem_pauta_id) do nothing
  returning id into v;
  if v is null then select id into v from public.sugestoes where origem_pauta_id = p_id; end if;
  update public.pautas set deleted_at = now(), deleted_by = auth.uid(), deleted_by_nome = public._actor_nome(),
         delete_motivo = 'Movida para Sugestões' where id = p_id;
  perform public.log_event('SUGESTÃO', format('Pauta "%s" (%s) saiu do calendário e foi para Sugestões (por %s).',
    p.titulo, to_char(p.data, 'DD/MM/YYYY'), public._actor_nome()));
  return v;
end $$;

-- Respostas do formulário: status "sugestao"
do $$ declare c text; begin
  select conname into c from pg_constraint where conrelid = 'public.pautas_recebidas'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%status%';
  if c is not null then execute format('alter table public.pautas_recebidas drop constraint %I', c); end if;
  alter table public.pautas_recebidas add constraint pautas_recebidas_status_check
    check (status in ('nova', 'em_analise', 'encaminhada', 'convertida', 'arquivada', 'sugestao'));
  select conname into c from pg_constraint where conrelid = 'public.pauta_recebida_eventos'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%acao%';
  if c is not null then execute format('alter table public.pauta_recebida_eventos drop constraint %I', c); end if;
  alter table public.pauta_recebida_eventos add constraint pauta_recebida_eventos_acao_check
    check (acao in ('recebida', 'status', 'encaminhada', 'convertida', 'nota', 'complemento_solicitado', 'sugestao'));
end $$;

-- Toda a equipe vê todas as respostas e o histórico delas
drop policy if exists pautas_recebidas_select on public.pautas_recebidas;
create policy pautas_recebidas_select on public.pautas_recebidas for select to authenticated
  using ((select public.is_member()));
drop policy if exists pauta_recebida_eventos_admin_select on public.pauta_recebida_eventos;
drop policy if exists pauta_recebida_eventos_select on public.pauta_recebida_eventos;
create policy pauta_recebida_eventos_select on public.pauta_recebida_eventos for select to authenticated
  using ((select public.is_member()));

-- Ações nas respostas: quem edita pautas (editor ou administrador)
create or replace function public.pauta_recebida_status(p_id uuid, p_status text, p_nota text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite alterar respostas.' using errcode = '42501'; end if;
  if p_status not in ('nova', 'em_analise', 'arquivada') then raise exception 'Status inválido.' using errcode = '22023'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.status in ('convertida', 'sugestao') then raise exception 'Esta resposta já foi transformada em pauta ou sugestão.' using errcode = '22023'; end if;
  if r.status = p_status then return; end if;
  update public.pautas_recebidas set status = p_status, visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'status', left(nullif(btrim(coalesce(p_nota, '')), ''), 2000),
          jsonb_build_object('de', r.status, 'para', p_status));
  perform public.log_event('SUGESTÃO', format('Resposta do formulário "%s" marcada como %s.', r.titulo,
    case p_status when 'em_analise' then 'em análise' when 'arquivada' then 'arquivada' else 'nova' end));
end $$;

create or replace function public.pauta_recebida_visualizar(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then return; end if;
  update public.pautas_recebidas set visualizada_em = now() where id = p_id and visualizada_em is null;
end $$;

create or replace function public.pauta_recebida_nota(p_id uuid, p_texto text, p_acao text default 'nota')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite anotar.' using errcode = '42501'; end if;
  if p_acao not in ('nota', 'complemento_solicitado') then raise exception 'Ação inválida.' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_texto, ''))) = 0 then raise exception 'Escreva a anotação.' using errcode = '22023'; end if;
  if not exists (select 1 from public.pautas_recebidas where id = p_id) then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe)
  values (p_id, auth.uid(), public._actor_nome(), p_acao, left(btrim(p_texto), 2000));
  update public.pautas_recebidas set visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
end $$;

-- Tornar sugestão (uma vez só por resposta)
create or replace function public.pauta_recebida_sugestao(p_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas; v uuid; v_desc text;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite criar sugestões.' using errcode = '42501'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.status = 'convertida' then raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '23505'; end if;
  select id into v from public.sugestoes where origem_resposta_id = p_id;
  if v is not null or r.status = 'sugestao' then raise exception 'Esta resposta já virou sugestão.' using errcode = '23505'; end if;
  select left(concat_ws(E'\n',
           format('Enviada por %s (%s) em %s.', r.nome, r.setor, to_char(r.enviado_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI')),
           case when r.data_atividade is not null then 'Data da atividade: ' || to_char(r.data_atividade, 'DD/MM/YYYY') end,
           case when r.local is not null then 'Local: ' || r.local end,
           (select string_agg(coalesce(c->>'pergunta', '') || ': ' || coalesce(c->>'resposta', ''), E'\n')
              from jsonb_each(coalesce(r.respostas->'campos', '{}'::jsonb)) e(k, c))), 5000)
    into v_desc;
  insert into public.sugestoes (titulo, tipo, editoria, descricao, origem_resposta_id)
  values (left(btrim(r.titulo), 200), 'FRIA', 'Serviços', v_desc, p_id)
  returning id into v;
  update public.pautas_recebidas set status = 'sugestao', visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'sugestao', 'Transformada em sugestão no Banco de ideias.', jsonb_build_object('sugestao_id', v));
  perform public.log_event('SUGESTÃO', format('Resposta do formulário "%s" virou sugestão.', r.titulo));
  return v;
end $$;

-- Conversão em pauta: agora com canais; quem edita pode converter
drop function if exists public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text);
create or replace function public.pauta_recebida_converter(
  p_id uuid, p_titulo text, p_data date, p_tipo text, p_nivel text, p_status text,
  p_responsaveis text[], p_formato text, p_editoria text, p_descricao text, p_canais text[] default '{}')
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas; v_pauta uuid;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite converter respostas.' using errcode = '42501'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.pauta_id is not null or r.status = 'convertida' then
    raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '23505';
  end if;
  if r.status = 'sugestao' then raise exception 'Esta resposta já virou sugestão. Agende a sugestão no Banco de ideias.' using errcode = '23505'; end if;
  insert into public.pautas (titulo, data, tipo, status, responsaveis, formato, editoria, descricao, canais)
  values (btrim(p_titulo), p_data, coalesce(p_tipo, 'FRIA'), coalesce(p_status, 'A Fazer'),
          coalesce(p_responsaveis, '{}'), nullif(btrim(coalesce(p_formato, '')), ''), coalesce(nullif(btrim(coalesce(p_editoria, '')), ''), 'Serviços'),
          nullif(btrim(coalesce(p_descricao, '')), ''), coalesce(p_canais, '{}'))
  returning id into v_pauta;
  update public.pautas_recebidas set status = 'convertida', pauta_id = v_pauta, visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'convertida', format('Convertida na pauta "%s" (%s).', btrim(p_titulo), to_char(p_data, 'DD/MM/YYYY')),
          jsonb_build_object('pauta_id', v_pauta));
  perform public.log_event('SUGESTÃO', format('Resposta do formulário "%s" convertida em pauta.', r.titulo));
  return v_pauta;
end $$;

-- ---------------------------------------------------------------- 10 domínio @cohab.mg.gov.br
create or replace function public.email_institucional(p_email text)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(lower(btrim(p_email)) ~ '^[a-z0-9._%+-]+@cohab\.mg\.gov\.br$', false)
$$;

-- Bloqueia criação de conta e troca de e-mail para fora do domínio exato
create or replace function public.auth_exige_dominio()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.email is not null and not public.email_institucional(new.email) then
    raise exception 'Somente e-mails @cohab.mg.gov.br podem acessar o sistema.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists auth_exige_dominio on auth.users;
create trigger auth_exige_dominio before insert or update of email on auth.users
  for each row execute function public.auth_exige_dominio();

-- Mesmo com sessão válida, só e-mail institucional tem papel no app (RLS inteira depende disto)
create or replace function public.current_app_role()
returns public.app_role
language sql stable security definer set search_path = public as $$
  select p.role from public.profiles p join auth.users u on u.id = p.id
   where p.id = auth.uid() and p.ativo and public.email_institucional(u.email)
$$;

-- ---------------------------------------------------------------- permissões das funções
revoke execute on function public.pauta_excluir(uuid, text), public.pauta_restaurar(uuid), public.pautas_lixeira(),
  public.pauta_para_sugestao(uuid), public.pauta_recebida_sugestao(uuid),
  public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text, text[]),
  public.prioridade_por_data(date), public.auth_exige_dominio()
  from public, anon;
grant execute on function public.pauta_excluir(uuid, text), public.pauta_restaurar(uuid), public.pautas_lixeira(),
  public.pauta_para_sugestao(uuid), public.pauta_recebida_sugestao(uuid),
  public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text, text[]),
  public.prioridade_por_data(date)
  to authenticated;
revoke execute on function public.auth_exige_dominio() from authenticated;

-- Recalcula a prioridade guardada das pautas ativas pela regra nova (sem registrar como edição)
alter table public.pautas disable trigger pautas_audit;
alter table public.pautas disable trigger pautas_stamp;
update public.pautas set nivel = public.prioridade_por_data(data) where status <> 'Publicado';
alter table public.pautas enable trigger pautas_stamp;
alter table public.pautas enable trigger pautas_audit;
