-- =============================================================================
-- 017 - Prioridades configuráveis e ações rápidas (duplicar / mover)
--
--  config_prioridade.regras (jsonb) guarda a configuração feita pelos administradores:
--    niveis      [{id, nome, cor, icone, descricao, ate_dias}]  do mais urgente ao menos urgente;
--                ate_dias = até quantos dias antes da data prevista (atrasada conta como 0);
--                o último nível não tem limite (vale para os demais prazos)
--    usar_prazo, usar_classificacao, usar_manual   critérios ligados
--    quente_nivel, fria_nivel                       nível pela classificação (null = não define)
--    precedencia  'mais_urgente' | 'ordem'          quando mais de um critério se aplica
--    ordem        ['manual','classificacao','prazo'] ordem usada em 'ordem'
--    padrao       nível quando nenhum critério define
--  regras = null significa a configuração original (1, 3 e 7 dias, só pelo prazo).
--
--  pautas.nivel_manual: nível escolhido na pauta (só vale com usar_manual).
--  Funções: prioridade_calcular, prioridade_config_salvar, prioridade_config_restaurar,
--           pauta_duplicar, pauta_mover.
-- Idempotente.
-- =============================================================================

-- ---------------------------------------------------------------- colunas
alter table public.config_prioridade add column if not exists regras jsonb;
alter table public.pautas add column if not exists nivel_manual text;
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.pautas'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) ilike '%nivel%' loop
    execute format('alter table public.pautas drop constraint %I', c);
  end loop;
  alter table public.pautas add constraint pautas_nivel_check
    check (char_length(nivel) between 1 and 40 and (nivel_manual is null or char_length(nivel_manual) between 1 and 40));
end $$;

-- ---------------------------------------------------------------- configuração original
create or replace function public.prioridade_regras_padrao()
returns jsonb language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'niveis', jsonb_build_array(
      jsonb_build_object('id','urgente','nome','Urgente','cor','#B91C1C','icone','alerta',  'descricao','Para hoje, amanhã ou com prazo vencido','ate_dias',1),
      jsonb_build_object('id','alta',   'nome','Alta',   'cor','#EA580C','icone','barras-3','descricao','Prazo curto','ate_dias',3),
      jsonb_build_object('id','media',  'nome','Média',  'cor','#EAB308','icone','barras-2','descricao','Prazo moderado','ate_dias',7),
      jsonb_build_object('id','baixa',  'nome','Baixa',  'cor','#1D4ED8','icone','barras-1','descricao','Prazo folgado','ate_dias',null)),
    'usar_prazo', true, 'usar_classificacao', false, 'usar_manual', false,
    'quente_nivel', null, 'fria_nivel', null,
    'precedencia', 'mais_urgente', 'ordem', jsonb_build_array('manual','classificacao','prazo'),
    'padrao', 'media')
$$;

create or replace function public.prioridade_regras()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select regras from public.config_prioridade where id = 1), public.prioridade_regras_padrao())
$$;

-- ---------------------------------------------------------------- cálculo (igual ao do app)
create or replace function public.prioridade_calcular(p_data date, p_tipo text, p_manual text)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  r jsonb := public.prioridade_regras();
  niveis jsonb := r -> 'niveis';
  ids text[] := array(select x ->> 'id' from jsonb_array_elements(niveis) x);
  dias int; cand_prazo text; cand_class text; cand_manual text; crit text; melhor int; i int; n jsonb;
begin
  if coalesce((r ->> 'usar_prazo')::boolean, false) and p_data is not null then
    dias := greatest(p_data - (now() at time zone 'America/Sao_Paulo')::date, 0);
    for n in select x from jsonb_array_elements(niveis) x loop
      if n -> 'ate_dias' is null or jsonb_typeof(n -> 'ate_dias') = 'null' or dias <= (n ->> 'ate_dias')::int then
        cand_prazo := n ->> 'id'; exit;
      end if;
    end loop;
  end if;
  if coalesce((r ->> 'usar_classificacao')::boolean, false) then
    cand_class := case when p_tipo = 'QUENTE' then r ->> 'quente_nivel' when p_tipo = 'FRIA' then r ->> 'fria_nivel' end;
    if not (cand_class = any(ids)) then cand_class := null; end if;
  end if;
  if coalesce((r ->> 'usar_manual')::boolean, false) and p_manual = any(ids) then cand_manual := p_manual; end if;

  if coalesce(r ->> 'precedencia', 'mais_urgente') = 'ordem' then
    for crit in select jsonb_array_elements_text(coalesce(r -> 'ordem', '["manual","classificacao","prazo"]'::jsonb)) loop
      if crit = 'manual' and cand_manual is not null then return cand_manual; end if;
      if crit = 'classificacao' and cand_class is not null then return cand_class; end if;
      if crit = 'prazo' and cand_prazo is not null then return cand_prazo; end if;
    end loop;
  else
    melhor := null;
    foreach crit in array array[cand_manual, cand_class, cand_prazo] loop
      if crit is not null then
        i := array_position(ids, crit);
        if melhor is null or i < melhor then melhor := i; end if;
      end if;
    end loop;
    if melhor is not null then return ids[melhor]; end if;
  end if;
  return coalesce(nullif(r ->> 'padrao', ''), ids[array_length(ids, 1)], 'media');
end $$;

-- compatibilidade: chamadas antigas pela data usam a mesma regra
create or replace function public.prioridade_por_data(p_data date)
returns text language sql stable security definer set search_path = public as $$
  select public.prioridade_calcular(p_data, null, null)
$$;

-- ---------------------------------------------------------------- carimbo da pauta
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
    -- exclusão/restauração e recálculo de prioridades não contam como edição
    if new.deleted_at is distinct from old.deleted_at or current_setting('app.recalculo_prioridade', true) = '1' then
      new.updated_by := old.updated_by;
      new.updated_at := old.updated_at;
      new.nivel := public.prioridade_calcular(new.data, new.tipo, new.nivel_manual);
      return new;
    end if;
  end if;
  new.nivel := public.prioridade_calcular(new.data, new.tipo, new.nivel_manual);
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------- histórico das pautas
-- Duplicar, mover e recalcular registram a própria mensagem
create or replace function public.audit_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('app.acao_rapida', true) = '1' or current_setting('app.recalculo_prioridade', true) = '1' then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    perform public.log_event('CRIAÇÃO', format('Nova pauta criada: "%s" (%s).', new.titulo, to_char(new.data, 'DD/MM/YYYY')));
  elsif tg_op = 'UPDATE' then
    if new.deleted_at is distinct from old.deleted_at then
      return new; -- registrado pelas funções de exclusão/restauração
    end if;
    if new.status is distinct from old.status then
      perform public.log_event('STATUS', format('Status de "%s" alterado de "%s" para "%s".', new.titulo, old.status, new.status));
    end if;
    if (new.titulo, new.data, new.tipo, new.responsaveis, new.formato, new.editoria, new.descricao, new.canais, new.formatos, new.nivel_manual)
       is distinct from
       (old.titulo, old.data, old.tipo, old.responsaveis, old.formato, old.editoria, old.descricao, old.canais, old.formatos, old.nivel_manual) then
      perform public.log_event('EDIÇÃO', format('Pauta "%s" atualizada.', new.titulo));
    end if;
  elsif tg_op = 'DELETE' then
    perform public.log_event('EXCLUSÃO', format('Pauta apagada definitivamente: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

-- ---------------------------------------------------------------- recálculo
create or replace function public._prioridade_recalcular()
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('app.recalculo_prioridade', '1', true);
  update public.pautas set nivel = nivel where deleted_at is null and status <> 'Publicado';
  perform set_config('app.recalculo_prioridade', '0', true);
end $$;

-- ---------------------------------------------------------------- salvar / restaurar (só administradores)
create or replace function public.prioridade_config_salvar(p_regras jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  n jsonb; ids text[] := '{}'; ant int := -1; qtd int; pos int := 0; r jsonb;
  icones text[] := array['alerta','barras-1','barras-2','barras-3','flag','bolt','fire','clock','arrow-up','arrow-down','star','circle'];
  ordem jsonb;
begin
  if not public.is_admin() then raise exception 'Somente administradores alteram as prioridades.' using errcode = '42501'; end if;
  if jsonb_typeof(p_regras -> 'niveis') <> 'array' then raise exception 'Níveis inválidos.' using errcode = '22023'; end if;
  qtd := jsonb_array_length(p_regras -> 'niveis');
  if qtd not between 2 and 8 then raise exception 'Use de 2 a 8 níveis de prioridade.' using errcode = '22023'; end if;

  for n in select x from jsonb_array_elements(p_regras -> 'niveis') x loop
    pos := pos + 1;
    if coalesce(n ->> 'id', '') !~ '^[a-z0-9][a-z0-9-]{0,39}$' or (n ->> 'id') = any(ids) then
      raise exception 'Identificador de nível inválido ou repetido.' using errcode = '22023'; end if;
    if char_length(btrim(coalesce(n ->> 'nome', ''))) not between 1 and 30 then
      raise exception 'Cada nível precisa de um nome com até 30 caracteres.' using errcode = '22023'; end if;
    if coalesce(n ->> 'cor', '') !~ '^#[0-9A-Fa-f]{6}$' then raise exception 'Cor inválida no nível "%".', n ->> 'nome' using errcode = '22023'; end if;
    if not (coalesce(n ->> 'icone', '') = any(icones)) then raise exception 'Ícone inválido no nível "%".', n ->> 'nome' using errcode = '22023'; end if;
    if char_length(coalesce(n ->> 'descricao', '')) > 200 then raise exception 'Descrição longa demais no nível "%".', n ->> 'nome' using errcode = '22023'; end if;
    if pos < qtd then
      if jsonb_typeof(n -> 'ate_dias') <> 'number' or (n ->> 'ate_dias')::numeric <> trunc((n ->> 'ate_dias')::numeric)
         or (n ->> 'ate_dias')::int not between 0 and 365 or (n ->> 'ate_dias')::int <= ant then
        raise exception 'Os dias precisam crescer do nível mais urgente para o menos urgente (0 a 365).' using errcode = '22023';
      end if;
      ant := (n ->> 'ate_dias')::int;
    end if;
    ids := ids || (n ->> 'id');
  end loop;

  if not (coalesce((p_regras ->> 'usar_prazo')::boolean, false) or coalesce((p_regras ->> 'usar_classificacao')::boolean, false)
          or coalesce((p_regras ->> 'usar_manual')::boolean, false)) then
    raise exception 'Escolha pelo menos um critério.' using errcode = '22023';
  end if;
  if p_regras ->> 'quente_nivel' is not null and not ((p_regras ->> 'quente_nivel') = any(ids)) then raise exception 'Nível da pauta quente inválido.' using errcode = '22023'; end if;
  if p_regras ->> 'fria_nivel'   is not null and not ((p_regras ->> 'fria_nivel') = any(ids))   then raise exception 'Nível da pauta fria inválido.' using errcode = '22023'; end if;
  if not (coalesce(p_regras ->> 'padrao', '') = any(ids)) then raise exception 'Nível padrão inválido.' using errcode = '22023'; end if;
  if coalesce(p_regras ->> 'precedencia', '') not in ('mais_urgente', 'ordem') then raise exception 'Regra de precedência inválida.' using errcode = '22023'; end if;
  ordem := coalesce(p_regras -> 'ordem', '[]'::jsonb);
  if jsonb_typeof(ordem) <> 'array' or jsonb_array_length(ordem) <> 3
     or not (ordem @> '["manual","classificacao","prazo"]'::jsonb) then
    raise exception 'Ordem dos critérios inválida.' using errcode = '22023';
  end if;

  r := jsonb_build_object(
    'niveis', (select jsonb_agg(jsonb_build_object('id', x ->> 'id', 'nome', btrim(x ->> 'nome'), 'cor', upper(x ->> 'cor'),
                 'icone', x ->> 'icone', 'descricao', btrim(coalesce(x ->> 'descricao', '')),
                 'ate_dias', case when ord < qtd then (x ->> 'ate_dias')::int end) order by ord)
               from jsonb_array_elements(p_regras -> 'niveis') with ordinality t(x, ord)),
    'usar_prazo', coalesce((p_regras ->> 'usar_prazo')::boolean, false),
    'usar_classificacao', coalesce((p_regras ->> 'usar_classificacao')::boolean, false),
    'usar_manual', coalesce((p_regras ->> 'usar_manual')::boolean, false),
    'quente_nivel', p_regras -> 'quente_nivel', 'fria_nivel', p_regras -> 'fria_nivel',
    'precedencia', p_regras ->> 'precedencia', 'ordem', ordem, 'padrao', p_regras ->> 'padrao');

  update public.config_prioridade set regras = r where id = 1;
  if not found then insert into public.config_prioridade (id, regras) values (1, r); end if;

  -- nível manual que deixou de existir volta para o automático
  perform set_config('app.recalculo_prioridade', '1', true);
  update public.pautas set nivel_manual = null where nivel_manual is not null and not (nivel_manual = any(ids));
  perform public._prioridade_recalcular();

  perform public.log_event('HIERARQUIA', format('Configuração de prioridades alterada por %s: níveis %s; critérios: %s.',
    public._actor_nome(),
    (select string_agg(x ->> 'nome', ', ' order by ord) from jsonb_array_elements(r -> 'niveis') with ordinality t(x, ord)),
    concat_ws(', ', case when (r ->> 'usar_prazo')::boolean then 'prazo' end,
                    case when (r ->> 'usar_classificacao')::boolean then 'classificação' end,
                    case when (r ->> 'usar_manual')::boolean then 'manual' end)));
  return r;
end $$;

create or replace function public.prioridade_config_restaurar()
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente administradores alteram as prioridades.' using errcode = '42501'; end if;
  update public.config_prioridade set regras = null, urgente_ate = 1, alta_ate = 3, media_ate = 7 where id = 1;
  perform public._prioridade_recalcular();
  perform public.log_event('HIERARQUIA', format('Configuração de prioridades restaurada para o padrão do sistema por %s.', public._actor_nome()));
  return public.prioridade_regras_padrao();
end $$;

-- ---------------------------------------------------------------- ações rápidas (menu do botão direito)
create or replace function public.pauta_duplicar(p_id uuid, p_data date)
returns uuid
language plpgsql security definer set search_path = public as $$
declare p public.pautas; v uuid;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite duplicar pautas.' using errcode = '42501'; end if;
  if p_data is null then raise exception 'Escolha a data da cópia.' using errcode = '22023'; end if;
  select * into p from public.pautas where id = p_id and deleted_at is null;
  if not found then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  perform set_config('app.acao_rapida', '1', true);
  insert into public.pautas (titulo, data, tipo, prioridade, status, responsaveis, formato, editoria, descricao, canais, formatos, nivel_manual)
  values (p.titulo, p_data, p.tipo, p.prioridade, case when p.status = 'Publicado' then 'A Fazer' else p.status end,
          p.responsaveis, p.formato, p.editoria, p.descricao, p.canais, p.formatos, p.nivel_manual)
  returning id into v;
  perform set_config('app.acao_rapida', '0', true);
  perform public.log_event('CRIAÇÃO', format('Pauta "%s" duplicada de %s para %s.', p.titulo, to_char(p.data, 'DD/MM/YYYY'), to_char(p_data, 'DD/MM/YYYY')));
  return v;
end $$;

create or replace function public.pauta_mover(p_id uuid, p_data date)
returns void
language plpgsql security definer set search_path = public as $$
declare p public.pautas;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite mover pautas.' using errcode = '42501'; end if;
  if p_data is null then raise exception 'Escolha a nova data.' using errcode = '22023'; end if;
  select * into p from public.pautas where id = p_id and deleted_at is null for update;
  if not found then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  if p.data = p_data then return; end if;
  perform set_config('app.acao_rapida', '1', true);
  update public.pautas set data = p_data where id = p_id;
  perform set_config('app.acao_rapida', '0', true);
  perform public.log_event('EDIÇÃO', format('Pauta "%s" movida de %s para %s.', p.titulo, to_char(p.data, 'DD/MM/YYYY'), to_char(p_data, 'DD/MM/YYYY')));
end $$;

-- ---------------------------------------------------------------- permissões
revoke all on function public.prioridade_regras_padrao() from public, anon;
revoke all on function public.prioridade_regras() from public, anon;
revoke all on function public.prioridade_calcular(date, text, text) from public, anon;
revoke all on function public._prioridade_recalcular() from public, anon, authenticated;
revoke all on function public.prioridade_config_salvar(jsonb) from public, anon;
revoke all on function public.prioridade_config_restaurar() from public, anon;
revoke all on function public.pauta_duplicar(uuid, date) from public, anon;
revoke all on function public.pauta_mover(uuid, date) from public, anon;
grant execute on function public.prioridade_regras_padrao() to authenticated;
grant execute on function public.prioridade_regras() to authenticated;
grant execute on function public.prioridade_calcular(date, text, text) to authenticated;
grant execute on function public.prioridade_config_salvar(jsonb) to authenticated;
grant execute on function public.prioridade_config_restaurar() to authenticated;
grant execute on function public.pauta_duplicar(uuid, date) to authenticated;
grant execute on function public.pauta_mover(uuid, date) to authenticated;

-- a equipe vê a mudança na hora
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'config_prioridade') then
    alter publication supabase_realtime add table public.config_prioridade;
  end if;
exception when undefined_object then null;
end $$;

select public._prioridade_recalcular();
