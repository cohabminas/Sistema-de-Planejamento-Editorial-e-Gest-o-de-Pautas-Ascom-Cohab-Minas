-- =============================================================================
-- 015 • Sugestões de categorização (histórico do preenchimento automático)
--  Destinos e formatos digitados pelo "+" ficam só na demanda; estas tabelas guardam
--  apenas os nomes já usados, que aparecem como sugestão ao digitar (Tab completa).
--  Excluir uma sugestão só a tira do preenchimento automático: a linha fica marcada
--  como removida (o nome do destino continua aparecendo nas demandas antigas).
--  Registrar: editor ou administrador. Excluir: administrador.
-- Idempotente.
-- =============================================================================
alter table public.canais_personalizados
  add column if not exists removida_em  timestamptz,
  add column if not exists removida_por uuid references auth.users(id) on delete set null;
alter table public.formatos_personalizados
  add column if not exists removida_em  timestamptz,
  add column if not exists removida_por uuid references auth.users(id) on delete set null;

-- Remoção física desativada: só pela função abaixo (preserva o nome nas demandas antigas)
revoke delete on public.canais_personalizados  from authenticated;
revoke delete on public.formatos_personalizados from authenticated;

-- Registra um nome usado (ou reativa um que tinha sido excluído). Sem erro se já existir.
create or replace function public.sugestao_registrar(p_tipo text, p_nome text, p_id text default null, p_canal text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_nome text := regexp_replace(btrim(coalesce(p_nome, '')), '\s+', ' ', 'g');
begin
  if not public.can_edit() then raise exception 'Sem permissão para registrar sugestões.' using errcode = '42501'; end if;
  if char_length(v_nome) not between 1 and 40 then raise exception 'Nome inválido.' using errcode = '22023'; end if;

  if p_tipo = 'destino' then
    if p_id is null or p_id !~ '^c-[a-z0-9]+(-[a-z0-9]+)*$' or char_length(p_id) not between 3 and 40 then
      raise exception 'Identificador de destino inválido.' using errcode = '22023';
    end if;
    update public.canais_personalizados set removida_em = null, removida_por = null
      where (id = p_id or lower(btrim(nome)) = lower(v_nome)) and removida_em is not null;
    if found then
      perform public.log_event('NOTA', format('Sugestão de destino reativada: "%s".', v_nome));
      return;
    end if;
    if exists (select 1 from public.canais_personalizados where id = p_id or lower(btrim(nome)) = lower(v_nome)) then return; end if;
    insert into public.canais_personalizados (id, nome) values (p_id, v_nome);
  elsif p_tipo = 'formato' then
    if char_length(coalesce(p_canal, '')) not between 1 and 40 then raise exception 'Destino inválido.' using errcode = '22023'; end if;
    update public.formatos_personalizados set removida_em = null, removida_por = null
      where canal = p_canal and lower(btrim(nome)) = lower(v_nome) and removida_em is not null;
    if found then
      perform public.log_event('NOTA', format('Sugestão de formato reativada: "%s" (%s).', v_nome, p_canal));
      return;
    end if;
    if exists (select 1 from public.formatos_personalizados where canal = p_canal and lower(btrim(nome)) = lower(v_nome)) then return; end if;
    insert into public.formatos_personalizados (canal, nome) values (p_canal, v_nome);
  else
    raise exception 'Tipo inválido.' using errcode = '22023';
  end if;
end $$;

-- Exclui uma sugestão do preenchimento automático (não mexe nas demandas)
create or replace function public.sugestao_excluir(p_tipo text, p_ref text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_nome text; v_canal text;
begin
  if not public.is_admin() then raise exception 'Somente administradores podem excluir sugestões.' using errcode = '42501'; end if;
  if p_tipo = 'destino' then
    update public.canais_personalizados set removida_em = now(), removida_por = auth.uid()
      where id = p_ref and removida_em is null returning nome into v_nome;
    if v_nome is null then raise exception 'Sugestão não encontrada.' using errcode = 'P0002'; end if;
    perform public.log_event('EXCLUSÃO', format('Sugestão de destino excluída do preenchimento automático: "%s".', v_nome));
  elsif p_tipo = 'formato' then
    update public.formatos_personalizados set removida_em = now(), removida_por = auth.uid()
      where id::text = p_ref and removida_em is null returning nome, canal into v_nome, v_canal;
    if v_nome is null then raise exception 'Sugestão não encontrada.' using errcode = 'P0002'; end if;
    perform public.log_event('EXCLUSÃO', format('Sugestão de formato excluída do preenchimento automático: "%s" (%s).', v_nome, v_canal));
  else
    raise exception 'Tipo inválido.' using errcode = '22023';
  end if;
end $$;

revoke all on function public.sugestao_registrar(text, text, text, text) from public, anon;
revoke all on function public.sugestao_excluir(text, text) from public, anon;
grant execute on function public.sugestao_registrar(text, text, text, text) to authenticated;
grant execute on function public.sugestao_excluir(text, text) to authenticated;
