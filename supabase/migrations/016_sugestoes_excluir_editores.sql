-- =============================================================================
-- 016 • Sugestões de categorização: editores e administradores podem excluir
--  A exclusão só tira o nome do preenchimento automático (não mexe nas demandas)
--  e fica registrada no histórico, por isso segue a mesma regra de quem cadastra.
-- Idempotente.
-- =============================================================================
create or replace function public.sugestao_excluir(p_tipo text, p_ref text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_nome text; v_canal text;
begin
  if not public.can_edit() then raise exception 'Sem permissão para excluir sugestões.' using errcode = '42501'; end if;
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
revoke all on function public.sugestao_excluir(text, text) from public, anon;
grant execute on function public.sugestao_excluir(text, text) to authenticated;
