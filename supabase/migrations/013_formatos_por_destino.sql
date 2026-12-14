-- =============================================================================
-- 013 • Formatos de conteúdo por destino, numa única demanda
--  pautas.formatos / sugestoes.formatos: { "instagram": ["Reels","Carrossel"], "youtube": ["Vídeo"] }
--  pautas.formato continua como resumo em texto (relatórios e telas antigas), agora até 300 caracteres.
-- Idempotente.
-- =============================================================================
alter table public.pautas    add column if not exists formatos jsonb not null default '{}'::jsonb;
alter table public.sugestoes add column if not exists formatos jsonb not null default '{}'::jsonb;

do $$ declare t text; c text; begin
  foreach t in array array['pautas', 'sugestoes'] loop
    for c in select conname from pg_constraint
              where conrelid = format('public.%I', t)::regclass and contype = 'c'
                and pg_get_constraintdef(oid) ilike '%char_length(formato)%' loop
      execute format('alter table public.%I drop constraint %I', t, c);
    end loop;
    execute format('alter table public.%I add constraint %I check (formato is null or char_length(formato) <= 300)', t, t || '_formato_check');
    begin
      execute format('alter table public.%I add constraint %I check (jsonb_typeof(formatos) = ''object'' and pg_column_size(formatos) <= 4000)', t, t || '_formatos_check');
    exception when duplicate_object then null; end;
  end loop;
end $$;

-- Alterar os formatos também conta como edição no histórico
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
    if (new.titulo, new.data, new.tipo, new.responsaveis, new.formato, new.editoria, new.descricao, new.canais, new.formatos)
       is distinct from
       (old.titulo, old.data, old.tipo, old.responsaveis, old.formato, old.editoria, old.descricao, old.canais, old.formatos) then
      perform public.log_event('EDIÇÃO', format('Pauta "%s" atualizada.', new.titulo));
    end if;
  elsif tg_op = 'DELETE' then
    perform public.log_event('EXCLUSÃO', format('Pauta apagada definitivamente: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

-- Mover para Sugestões leva os formatos junto
create or replace function public.pauta_para_sugestao(p_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare p public.pautas; v uuid;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite mover pautas.' using errcode = '42501'; end if;
  select * into p from public.pautas where id = p_id for update;
  if not found or p.deleted_at is not null then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  insert into public.sugestoes (titulo, tipo, formato, formatos, editoria, descricao, canais, origem_pauta_id)
  values (p.titulo, p.tipo, p.formato, p.formatos, p.editoria, p.descricao, p.canais, p.id)
  on conflict (origem_pauta_id) do nothing
  returning id into v;
  if v is null then select id into v from public.sugestoes where origem_pauta_id = p_id; end if;
  update public.pautas set deleted_at = now(), deleted_by = auth.uid(), deleted_by_nome = public._actor_nome(),
         delete_motivo = 'Movida para Sugestões' where id = p_id;
  perform public.log_event('SUGESTÃO', format('Pauta "%s" (%s) saiu do calendário e foi para Sugestões (por %s).',
    p.titulo, to_char(p.data, 'DD/MM/YYYY'), public._actor_nome()));
  return v;
end $$;
