-- =============================================================================
-- 012 • Excluir respostas recebidas pelo formulário (Sugestões › Formulários)
-- Exclusão lógica: a resposta some da lista da equipe, mas fica guardada no
-- banco com quem excluiu e quando, e o histórico do sistema registra a ação.
-- Idempotente.
-- =============================================================================
alter table public.pautas_recebidas
  add column if not exists excluida_em       timestamptz,
  add column if not exists excluida_por      uuid references auth.users(id) on delete set null,
  add column if not exists excluida_por_nome text;

drop policy if exists pautas_recebidas_select on public.pautas_recebidas;
create policy pautas_recebidas_select on public.pautas_recebidas for select to authenticated
  using ((select public.is_member()) and excluida_em is null);

create or replace function public.pauta_recebida_excluir(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite excluir respostas.' using errcode = '42501'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.excluida_em is not null then return; end if;
  update public.pautas_recebidas
     set excluida_em = now(), excluida_por = auth.uid(), excluida_por_nome = public._actor_nome()
   where id = p_id;
  perform public.log_event('SUGESTÃO', format('Resposta do formulário "%s" (enviada por %s) excluída por %s.',
    r.titulo, coalesce(r.nome, 'não informado'), public._actor_nome()));
end $$;

revoke execute on function public.pauta_recebida_excluir(uuid) from public, anon;
grant execute on function public.pauta_recebida_excluir(uuid) to authenticated;
